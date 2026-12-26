// The input row over the prompt on a computer (Terminal.jsx, InputLine.jsx, scripts/h5-shell/input-block.mjs; "The input row over the prompt" in
// docs/design/page-terminal-and-bottom-bar.md) in real headless Chromium with a real mouse and keyboard, the API mocked, the page's real xterm on a fake
// WebSocket, Chromium's fake microphone and a fake speech service (scripts/h5-input-row-kit.cjs). The phone is scripts/test-h5-input-row-phone-browser.cjs.
// 1280 x 720, no touch, a Claude terminal: no bottom bar, no handle and no gutter; our row lies exactly on Claude's prompt row, one terminal row high, in the
// terminal's font, with a green prompt mark, the hint, the mic and (with text) the send arrow; it takes the focus; typing, translating and sending keep it;
// a draft grows a row per line upward; a click on the mark, or Esc, folds it (a red mark over Claude's own, nothing else on that row) and a click or Ctrl+;
// brings it back with the draft; an empty row leaves text typed into the terminal seen; the row follows the footer as it grows and shrinks and stays when scrolled
// back; the mouse handle's inset; Claude's question hides it and it comes back with the focus; the browser request card; the right click's tools; the mic
// (hold, release far, a short click, Ctrl+', a blocked microphone, another session meanwhile; the choice bubbles are in
// scripts/test-h5-voice-bubbles-browser.cjs); reduced motion; a plain shell has the same row on its own prompt (it leaves while a command runs or a full-screen program shows);
// Chinese; a narrow window; the switch off keeps the classic bar. No PTY resize but the mode's own. H5_SHOT_DIR=<dir> saves screenshots.
const assert = require('node:assert/strict');
const { grownChecks, ontoPrompt, focusIs, area, CLEAR, columnCovered, around, near, pageErrors, useOrigin, openPage, rect, place, sentOf, resizesOf, focusOf, shot, screenOf, onRow, drawBoxed, dialogField, drawDialog, drawFooter, drawList, onPrompt, openMenu, inputIs, caption, settle, modeIs, claudeOn, centre, cardKit, launch, promptOf, SHELL_PROMPT, drawShell, runCommand } = require('./h5-input-row-kit.cjs');
useOrigin('http://localhost:4597');
const GREEN = 'rgb(102, 187, 106)'; // the theme's success colour: our row
const handleShown = page => page.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block', null, { timeout: 5000 });
// The shown session's question, set in the page's state (and in the mock, so a poll says the same).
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
// The text typed into Claude's own input, on its prompt row (the cursor is left there, as Claude Code leaves it).
const typeInPrompt = (page, under, text) => page.evaluate(([rows, value]) => new Promise(done => { const term = window.terms.at(-1); term.write(`\x1b[${term.rows - rows};3H\x1b[K${value}`, done); }), [under, text]);

(async () => {
  const browser = await launch();
  try {
    // ── 1280 x 720, a mouse: the row on the prompt, its look, typing, sending, growing, folding and coming back ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      assert.equal(await page.evaluate(() => document.documentElement.dataset.input), 'pointer', 'a mouse and no touch screen is the pointer mode');
      await claudeOn(page);
      // Before Claude has drawn its prompt there is nowhere to lie: nothing is drawn, and the terminal has the whole area (no bar, no gutter).
      await modeIs(page, 'none');
      const bare = await page.evaluate(() => {
        const app = document.getElementById('h5-app').getBoundingClientRect();
        const box = document.getElementById('h5-terminal').getBoundingClientRect();
        const term = document.querySelector('.h5-xterm:not([hidden])').getBoundingClientRect();
        const bar = document.getElementById('h5-bottom');
        const style = getComputedStyle(bar);
        return { appBottom: app.bottom, areaBottom: box.bottom, gutter: term.left - box.left, termHeight: term.height, boxHeight: box.height, position: style.position, shadow: style.boxShadow, surface: style.backgroundColor,
          fieldHeight: document.getElementById('h5-translate').getBoundingClientRect().height, tools: getComputedStyle(document.getElementById('h5-actions')).visibility,
          keys: document.querySelectorAll('#h5-keys').length, handle: document.querySelectorAll('#h5-input-block-show').length, mark: getComputedStyle(document.getElementById('h5-row-prompt')).visibility };
      });
      near(bare.areaBottom, bare.appBottom, 0.5, 'no bottom bar: the terminal area reaches the bottom of the page');
      near(bare.gutter, 4, 0.5, 'no gutter: the terminal keeps its usual 4px');
      near(bare.termHeight, bare.boxHeight - 6, 1, 'the terminal has the full height of its box');
      assert.equal(bare.position, 'absolute', 'the bar floats over the terminal and reserves nothing');
      assert.equal(bare.shadow, 'none', 'no elevation');
      assert.equal(bare.surface, 'rgba(0, 0, 0, 0)', 'no surface of its own');
      assert.equal(bare.fieldHeight, 0, 'the draft box has no height, and is not display none');
      assert.equal(bare.tools, 'hidden', 'the tools are not shown');
      assert.deepEqual([bare.keys, bare.handle, bare.mark], [0, 0, 'hidden'], 'no key row, no handle, and no prompt mark while there is no prompt row');
      const before = (await resizesOf(page)).length;

      // Claude draws its footer: our row lies on the prompt row, by itself, with the focus.
      const under = await drawFooter(page, 0);
      await modeIs(page, 'open');
      await onPrompt(page, under);
      const screen = await screenOf(page);
      const cols = await page.evaluate(() => window.terms.at(-1).cols);
      const cellWidth = await page.evaluate(() => document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect().width / window.terms.at(-1).cols);
      const open = await place(page);
      near(open.b.left, screen.left + 2 * cellWidth, 0.6, 'the row starts where Claude\'s text does: the two cells of its mark are left alone');
      near(open.b.right, open.a.right, 0.5, 'and goes to the right edge of the terminal area');
      near(open.b.height, screen.cell, 0.6, 'it is exactly one terminal row high');
      assert.ok(onRow(screen, open.b.top) < 0.6 && onRow(screen, open.b.bottom) < 0.6, 'it covers a whole row');
      await focusIs(page, 'field', 'on a computer our row takes the focus');
      const mark = await promptOf(page);
      assert.deepEqual([mark.owner, mark.label, mark.text, mark.background], ['ours', 'Use the terminal\'s own input', '', 'rgba(0, 0, 0, 0)'], 'our row draws no mark: a clear button lies on Claude\'s own');
      near(mark.left, screen.left, 0.5, 'on Claude\'s mark');
      near(mark.width, 2 * cellWidth, 0.6, 'the glyph and the space after it: two cells');
      near(mark.height, screen.cell, 0.6, 'one row');
      assert.deepEqual(await around(page), { left: 'mark', above: 'terminal', below: 'terminal' }, 'nothing else of the page lies over the terminal');
      const look = await page.evaluate(() => {
        const form = document.getElementById('h5-translate');
        const input = document.getElementById('h5-translate-input');
        const style = getComputedStyle(input);
        const f = getComputedStyle(form);
        const xterm = window.terms.at(-1).options;
        const send = document.getElementById('h5-translate-send');
        return { font: style.fontFamily === xterm.fontFamily, size: style.fontSize === `${xterm.fontSize}px`, line: parseFloat(style.lineHeight), height: input.getBoundingClientRect().height, caret: style.caretColor,
          placeholder: input.placeholder, background: f.backgroundColor, radius: f.borderRadius, shadow: f.boxShadow, border: f.borderTopWidth + f.borderBottomWidth, outline: getComputedStyle(input).outlineStyle,
          mic: document.querySelectorAll('#h5-line-mic').length, send: send.getBoundingClientRect().width, sendHidden: getComputedStyle(send).visibility, buttons: [...form.querySelectorAll('button')].map(node => node.id) };
      });
      assert.ok(look.font && look.size, 'the terminal\'s font and size');
      near(look.line, screen.cell, 0.6, 'the terminal\'s row height');
      near(look.height, screen.cell, 0.6, 'the field is one row');
      assert.equal(look.caret, GREEN, 'a thin green caret');
      assert.match(look.placeholder, /^Enter sends, (Option|Alt)\+Enter translates$/);
      assert.equal(look.background, 'rgb(18, 18, 18)', 'the terminal\'s own background, opaque');
      assert.deepEqual([look.radius, look.shadow, look.border, look.outline], ['0px', 'none', '0px0px', 'none'], 'no card, no border, no focus ring');
      assert.deepEqual([look.mic, look.send, look.sendHidden], [1, 0, 'hidden'], 'the mic; no send arrow while the row is empty');
      assert.deepEqual(look.buttons, ['h5-line-tools', 'h5-line-mic', 'h5-translate-send'], 'the tools\' plus, the mic and the send arrow: nothing else in the row');
      assert.equal((await resizesOf(page)).length, before, 'the row coming resized nothing');
      await shot(page, 'ours');

      // Typing: the send arrow comes; Enter sends as typed; the row stays ours with the focus.
      await page.keyboard.type('\u5148\u770b\u4e00\u4e0b\u8d39\u7528');
      const arrow = await rect(page, '#h5-translate-send');
      near(arrow.width, 24, 0.5, 'the send arrow, 24px wide');
      near(arrow.height, screen.cell, 0.6, 'and one row high');
      assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('h5-translate-send')).color), 'rgb(144, 202, 249)', 'in the primary colour');
      // The plus opens the tools' menu (the right click opens the same).
      await page.locator('#h5-line-tools').click();
      await page.locator('#h5-translate-button').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#h5-line-commands').isVisible(), true);
      await page.waitForTimeout(300);
      await shot(page, 'tools-menu');
      await page.keyboard.press('Escape');
      await page.locator('#h5-translate-button').waitFor({ state: 'hidden' });
      await focusIs(page, 'field');
      await shot(page, 'typed');
      const sentAs = text => page.waitForFunction(value => window.sockets.at(-1).sent.some(item => item.includes(value)), text, { timeout: 5000 });
      await page.keyboard.press('Enter');
      await sentAs('\u5148\u770b\u4e00\u4e0b\u8d39\u7528');
      assert.deepEqual(server.translations, [], 'Enter sends the typed text unchanged, without a translation');
      await inputIs(page, '');
      assert.equal((await place(page)).mode, 'open');
      await focusIs(page, 'field', 'the focus stays after a send');
      // The arrow does the same.
      await page.keyboard.type('arrow words');
      await page.locator('#h5-translate-send').click();
      await sentAs('arrow words');
      assert.deepEqual(server.translations, [], 'the arrow translates nothing');
      await inputIs(page, '');
      // Alt+Enter translates and sends the result; the menu row does too.
      const translated = count => page.waitForFunction(wanted => window.sockets.at(-1).sent.filter(item => item.includes('Translated text')).length === wanted, count, { timeout: 5000 });
      await page.keyboard.type('\u7b2c\u4e8c\u53e5');
      await page.keyboard.press('Alt+Enter');
      await translated(1);
      assert.deepEqual(server.translations, ['\u7b2c\u4e8c\u53e5'], 'Alt+Enter translates');
      await inputIs(page, '');
      await page.keyboard.type('by menu');
      await page.locator('#h5-line-tools').click();
      await page.locator('#h5-translate-button').click();
      await translated(2);
      assert.deepEqual(server.translations.slice(1), ['by menu'], 'the menu row translates');
      await inputIs(page, '');

      // A draft of several lines adds a row per line, upward; the bottom edge stays on the prompt row.
      await page.keyboard.type('line one');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('line two');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('line three');
      await page.waitForFunction(cell => Math.abs(document.getElementById('h5-bottom').getBoundingClientRect().height - 3 * cell) < 1.5, screen.cell);
      const grown = await place(page);
      near(grown.b.bottom, open.b.bottom, 0.6, 'the bottom edge did not move');
      near((await promptOf(page)).bottom, grown.b.bottom, 0.6, 'the button stays on Claude\'s row, the last one');
      await page.waitForTimeout(300); // the menu has faded out
      assert.equal(await columnCovered(page), true, 'the terminal\'s own rule and prompt are not seen beside the draft');
      await shot(page, 'three-lines');
      // Every line the draft adds covers the whole width, up to the most it takes on this window; then it scrolls inside.
      await grownChecks(page, [2, 3], { label: 'computer' });
      await page.locator('#h5-translate-input').fill(Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n'));
      await page.waitForFunction(cell => document.getElementById('h5-bottom').getBoundingClientRect().height > 5 * cell, screen.cell);
      const most = await page.evaluate(cell => { const bar = document.getElementById('h5-bottom').getBoundingClientRect(); const left = document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect().left + 3; const rows = Math.round(bar.height / cell); return Array.from({ length: rows - 1 }, (_, i) => Boolean(document.elementFromPoint(left, bar.top + (i + 0.5) * cell)?.closest('#h5-bottom'))); }, screen.cell);
      assert.ok(most.length >= 5 && most.every(Boolean), `the most lines: ${most.length} added rows covered`);
      await shot(page, 'most-lines');
      await page.locator('#h5-translate-input').fill('line one\nline two\nline three');
      await page.waitForFunction(cell => Math.abs(document.getElementById('h5-bottom').getBoundingClientRect().height - 3 * cell) < 1.5, screen.cell);

      // With a pointer nothing grows: a click one row above the line is the terminal's.
      const above = await rect(page, '#h5-translate');
      await page.mouse.click(above.left + 40, above.top - screen.cell - 8); // (above the rule this grown draft draws)
      await focusIs(page, 'terminal', 'a click above the line goes to the terminal');
      await page.locator('#h5-translate-input').click();
      // A click on Claude's mark folds our row away: Claude's own input shows with its own cursor, nothing is drawn, the draft is kept, the focus in the terminal.
      await page.locator('#h5-row-prompt').click();
      await modeIs(page, 'collapsed');
      const folded = await promptOf(page);
      assert.deepEqual([folded.owner, folded.label, folded.text, folded.background], ['terminal', 'Use the input line', '', 'rgba(0, 0, 0, 0)'], 'the terminal\'s input');
      assert.equal(await page.locator('#h5-row-note').count(), 0, 'no caption with a mouse');
      near(folded.left, screen.left, 0.5, 'on Claude\'s own mark');
      near(folded.bottom, open.b.bottom, 0.6, 'on the prompt row');
      near(folded.width, 2 * cellWidth, 0.6, 'two cells');
      const bar = await rect(page, '#h5-bottom');
      near(bar.width, 0, 0.6, 'the row is not drawn');
      assert.equal(await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y).closest('.h5-xterm')), [folded.right + 30, folded.top + folded.height / 2]), true, 'the rest of the row is the terminal\'s');
      await focusIs(page, 'terminal', 'the terminal has the focus');
      assert.equal(await page.locator('#h5-line-mic').count(), 0, 'no mic and no hint on the terminal\'s input');
      assert.equal((await rect(page, '#h5-translate')).height, 0);
      await shot(page, 'folded');
      // Typing now goes to the terminal.
      const sent = (await sentOf(page)).length;
      await page.keyboard.type('x');
      await page.waitForFunction(count => window.sockets.at(-1).sent.length > count, sent);
      // A click again brings it back: the draft is there, the focus in the field, with a short fade.
      await page.locator('#h5-row-prompt').click();
      assert.ok(await page.evaluate(() => document.getAnimations().some(animation => animation.id === 'h5-motion:input-block-open')), 'our row fades in');
      await modeIs(page, 'open');
      await settle(page);
      assert.equal(await page.evaluate(() => document.getElementById('h5-translate-input').value), 'line one\nline two\nline three', 'the draft is kept');
      await focusIs(page, 'field');
      await page.fill('#h5-translate-input', '');
      // Esc in the field folds; Ctrl+; from the terminal brings it back with the focus.
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await focusIs(page, 'terminal');
      assert.equal((await promptOf(page)).label, 'Use the input line');
      await page.keyboard.press('Control+;');
      await modeIs(page, 'open');
      await settle(page);
      await focusIs(page, 'field');

      // Claude's own input holds text under our empty row: nothing is drawn over it. Claude's grey suggestion is no text, and is covered.
      const drawn = () => page.evaluate(() => ({ hollow: document.getElementById('h5-bottom').hasAttribute('data-hollow'), background: getComputedStyle(document.getElementById('h5-bottom')).backgroundColor, field: getComputedStyle(document.getElementById('h5-translate')).backgroundColor }));
      await typeInPrompt(page, under, 'typed into Claude');
      await page.waitForFunction(() => document.getElementById('h5-bottom').hasAttribute('data-hollow'), null, { timeout: 4000 });
      assert.deepEqual(await drawn(), { hollow: true, background: 'rgba(0, 0, 0, 0)', field: 'rgba(0, 0, 0, 0)' });
      await shot(page, 'terminal-holds-text');
      await page.keyboard.type('a');
      await page.waitForFunction(() => !document.getElementById('h5-bottom').hasAttribute('data-hollow'), null, { timeout: 4000 });
      assert.match((await drawn()).background, /^rgb\(/, 'a draft of ours covers it');
      await page.fill('#h5-translate-input', '');
      await typeInPrompt(page, under, '\x1b[2mTry "fix the tests"\x1b[0m');
      await page.waitForFunction(() => !document.getElementById('h5-bottom').hasAttribute('data-hollow'), null, { timeout: 4000 });
      assert.equal((await resizesOf(page)).length, before, 'nothing of all this resized the terminal');
      await context.close();
    }

    // ── One row at any font size, on the terminal's grid ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server);
      await ontoPrompt(page);
      const before = (await resizesOf(page)).length;
      for (const size of [9, 11, 13]) { // sizes whose rows still fit the window: the terminal keeps the PTY's rows
        await page.evaluate(value => { window.terms.at(-1).options.fontSize = value; }, size);
        await page.waitForTimeout(300); // the terminal is fitted again (other columns and rows), then Claude redraws its footer
        await drawFooter(page, 0);
        await page.waitForFunction(value => {
          const screen = document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect();
          const cell = screen.height / window.terms.at(-1).rows;
          const bar = document.getElementById('h5-bottom').getBoundingClientRect();
          const mark = document.getElementById('h5-row-prompt').getBoundingClientRect();
          const k = (bar.bottom - screen.top) / cell;
          return getComputedStyle(document.getElementById('h5-translate-input')).fontSize === `${value}px` && Math.abs(bar.height - cell) < 0.8 && Math.abs(mark.height - cell) < 0.8 && Math.abs(k - Math.round(k)) * cell < 0.6;
        }, size, { timeout: 4000 });
      }
      assert.equal((await resizesOf(page)).length, before, 'the row sends no resize of its own');
      await context.close();
    }

    // ── The row follows Claude's prompt row: the footer grows and shrinks; scrolled back it stays ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      await page.setViewportSize({ width: 1440, height: 900 });
      await claudeOn(page);
      await page.waitForTimeout(300);
      const scroll = Array.from({ length: 80 }, (_, i) => `output ${i}`).join('\r\n');
      await page.evaluate(text => new Promise(done => window.terms.at(-1).write(`${text}\r\n`, done)), scroll);
      const none = await drawFooter(page, 0);
      await modeIs(page, 'open');
      await onPrompt(page, none);
      const resizes = (await resizesOf(page)).length;
      await shot(page, 'follow-0-agents');
      const low = await place(page);
      const screen = await screenOf(page);
      // Six agents: the prompt row goes up by eight rows, the row with it, with no animation and no transition.
      const six = await drawFooter(page, 6);
      await onPrompt(page, six);
      near((await place(page)).bottom - low.bottom, (six - none) * screen.cell, 0.8, 'moved up by the rows the footer grew');
      assert.deepEqual(await page.evaluate(() => { const bar = document.getElementById('h5-bottom'); return [document.getAnimations().filter(a => a.effect?.target === bar).length, getComputedStyle(bar).transitionProperty]; }), [0, 'box-shadow'], 'a jump');
      await shot(page, 'follow-6-agents');
      // Folded, the red mark follows the same row.
      await page.locator('#h5-row-prompt').click();
      await modeIs(page, 'collapsed');
      const one = await drawFooter(page, 1);
      await onPrompt(page, one);
      await page.locator('#h5-row-prompt').click();
      await modeIs(page, 'open');
      await settle(page);
      // A draft of several lines grows upward from the prompt row.
      await page.fill('#h5-translate-input', 'one\ntwo\nthree');
      await onPrompt(page, one);
      near((await rect(page, '#h5-bottom')).height, 3 * screen.cell, 1.5, 'three rows');
      await page.fill('#h5-translate-input', '');
      // Scrolled back into the history: it stays where it was.
      const before = await place(page);
      await page.evaluate(() => window.terms.at(-1).scrollLines(-30));
      await page.waitForTimeout(200);
      near((await place(page)).bottom, before.bottom, 0.5, 'scrolled back, it stays');
      assert.equal((await place(page)).mode, 'open');
      await page.evaluate(() => window.terms.at(-1).scrollToBottom());
      await onPrompt(page, one);
      assert.equal((await resizesOf(page)).length, resizes, 'following never resizes the terminal');
      await context.close();
    }

    // ── The mouse handle on the right at the row's height: the row leaves 56px, so the mic is never under it ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server);
      await claudeOn(page);
      await handleShown(page);
      const mouse = await rect(page, '#h5-mouse-handle');
      const screen = await screenOf(page);
      // The footer is drawn so that the prompt row is at the handle's height.
      const rows = Math.round((screen.bottom - (mouse.top + mouse.height / 2)) / screen.cell);
      await page.evaluate(count => new Promise(done => {
        const term = window.terms.at(-1);
        const rule = '\u2500'.repeat(term.cols - 1);
        const lines = [rule, '\u276f\u00a0', rule, ...Array.from({ length: count - 1 }, (_, i) => `  status ${i}`)];
        term.write(`\x1b[2J\x1b[${term.rows - lines.length + 1};1H${lines.join('\r\n')}\x1b[${term.rows - lines.length + 2};3H`, done);
      }), rows);
      await modeIs(page, 'open');
      await page.waitForFunction(() => { const a = document.getElementById('h5-terminal').getBoundingClientRect(); const b = document.getElementById('h5-bottom').getBoundingClientRect(); return Math.abs(a.right - b.right - 56) < 0.6; }, null, { timeout: 4000 });
      const mic = await rect(page, '#h5-line-mic');
      const h2 = await rect(page, '#h5-mouse-handle');
      assert.ok(mic.right <= h2.left - 11, 'the mic is left of the handle');
      const under = await drawFooter(page, 0);
      await onPrompt(page, under);
      const now = await place(page);
      near(now.a.right - now.b.right, now.b.bottom > h2.top && now.b.top < h2.bottom ? 56 : 0, 0.5, 'at another height there is no inset');
      await context.close();
    }

    // ── Claude's question: the row is not drawn (no bar either), and it comes back with the focus when the question is over ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      const ask = asker(page, server);
      const stays = async (mode, label) => { await page.waitForTimeout(600); assert.equal((await place(page)).mode, mode, label); };
      await ontoPrompt(page);
      const before = (await resizesOf(page)).length;
      await page.keyboard.type('keep the draft');
      await page.evaluate(() => document.getElementById('h5-translate-input').setSelectionRange(2, 2));
      await ask('select');
      await modeIs(page, 'none');
      await focusIs(page, 'terminal', 'the answer is typed into the terminal');
      assert.equal((await promptOf(page)).hidden, true, 'no mark over the question');
      assert.equal((await rect(page, '#h5-translate')).height, 0);
      near((await rect(page, '#h5-terminal')).bottom, (await rect(page, '#h5-app')).bottom, 0.5, 'and no bottom bar');
      await shot(page, 'question');
      await ask(null);
      await modeIs(page, 'open');
      await settle(page);
      await focusIs(page, 'field', 'the focus is back in the field');
      assert.deepEqual(await page.evaluate(() => { const i = document.getElementById('h5-translate-input'); return [i.value, i.selectionStart, i.selectionEnd]; }), ['keep the draft', 14, 14], 'the draft, the caret at its end');
      // Two questions in a row: away between them, back once at the end.
      await ask('select');
      await modeIs(page, 'none');
      await ask(null);
      await ask('accept');
      await stays('none', 'the second question keeps it away');
      await ask(null);
      await modeIs(page, 'open');
      // Folded by the person before the question: the red mark comes back, not our row.
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await ask('select');
      await modeIs(page, 'none');
      await ask(null);
      await modeIs(page, 'collapsed');
      await stays('collapsed', 'it was folded before');
      await focusIs(page, 'terminal');
      await page.keyboard.press('Control+;');
      await modeIs(page, 'open');
      // The focus moved to another field during the question: the row comes back without taking it.
      await ask('select');
      await modeIs(page, 'none');
      await page.locator('#h5-task-search input, #h5-search-input, input[type="search"]').first().focus().catch(() => {});
      const elsewhere = await focusOf(page);
      await ask(null);
      await modeIs(page, 'open');
      await page.waitForTimeout(200);
      if (elsewhere !== 'terminal' && elsewhere !== 'none') assert.equal(await focusOf(page), elsewhere, 'the focus stays where the person put it');
      assert.equal((await resizesOf(page)).length, before, 'a question resizes nothing');
      await context.close();
    }

    // ── The browser request card of the session shown (Terminal.jsx `SessionRequest`) stays fully visible and usable beside the row ──
    {
      const server = { translations: [], question: null, answers: [] };
      const { context, page } = await openPage(browser, server, { requests: true });
      const card = cardKit(page, server);
      await ontoPrompt(page);
      // Our row at one line, three status rows under it: the card sits above it.
      const open = await card.check('open');
      assert.ok(open.card.bottom <= open.bar.top + 0.5, 'open: the card is above the row');
      // Three lines: the row grows upward and the card is above its new top (an answer to a request moves the focus to the terminal: back into the field first).
      await page.locator('#h5-translate-input').click();
      await page.keyboard.type('line one');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('line two');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('line three');
      await page.waitForTimeout(150);
      const three = await card.check('three lines');
      assert.ok(three.bar.top < open.bar.top - 20, 'the row did grow');
      assert.ok(three.card.bottom <= three.bar.top + 0.5, 'three lines: the card is above the grown row');
      // A card that is already shown follows a row that grows under it.
      await card.push([card.request()]);
      await page.locator('#h5-session-request .h5-browser-request').waitFor({ timeout: 8000 });
      await page.locator('#h5-translate-input').click();
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('line four');
      await page.waitForTimeout(250);
      const grown = await page.evaluate(() => ({ cardBottom: document.getElementById('h5-session-request').getBoundingClientRect().bottom, barTop: document.getElementById('h5-bottom').getBoundingClientRect().top }));
      assert.ok(grown.cardBottom <= grown.barTop + 0.5, `a card already shown follows the growing row (${JSON.stringify(grown)})`);
      await card.push([]);
      await page.locator('#h5-session-request').waitFor({ state: 'detached', timeout: 5000 });
      // Folded: only the mark is drawn, and the card is back at the bottom.
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await card.check('folded', 8, { overlap: true });
      await context.close();
      // A tall footer (twelve agents): the card has room under the row and stays at the bottom.
      const highServer = { translations: [], question: null, answers: [] };
      const high = await openPage(browser, highServer, { requests: true });
      await ontoPrompt(high.page, 12);
      const under = await cardKit(high.page, highServer).check('open and high', 8);
      assert.ok(under.card.top >= under.bar.bottom + 0.5, 'open and high: the card is under the row');
      await high.context.close();
      // A window too short for the card and the row: the card is on top, inside the area, its buttons work.
      const shortServer = { translations: [], question: null, answers: [] };
      const short = await openPage(browser, shortServer, { requests: true, viewport: { width: 1280, height: 214 } });
      await ontoPrompt(short.page);
      const tight = await cardKit(short.page, shortServer).check('short window', null, { overlap: true });
      assert.equal(tight.over, '9', 'a short window: the card is the layer on top');
      await short.context.close();
    }

    // ── The right click: the tools that had buttons, each doing what the button does ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      await ontoPrompt(page);
      await modeIs(page, 'open');
      await settle(page);
      await ontoPrompt(page);
      await openMenu(page);
      const rows = await page.locator('#h5-more-menu [role="menuitem"]:visible').evaluateAll(items => items.map(node => [node.id, node.textContent]));
      assert.deepEqual(rows, [['h5-line-image', 'Upload image or file'], ['h5-line-voice', 'Voice inputCtrl+\''], ['h5-line-commands', 'Saved commands'], ['h5-line-docs', 'Docs'],
        ['h5-line-recent', 'Recent sessions'], ['h5-translate-button', 'Translate and send'], ['h5-line-collapse', 'Use the terminal\'s own inputEsc']]);
      await page.waitForTimeout(350);
      await shot(page, 'menu');
      await page.keyboard.press('Escape');
      await page.locator('#h5-line-collapse').waitFor({ state: 'hidden' });
      assert.equal((await place(page)).mode, 'open', 'Escape in the menu closes the menu only');
      assert.equal(await page.evaluate(() => { const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.getElementById('h5-translate-input').dispatchEvent(event); return event.defaultPrevented; }), true, 'not the browser\'s own menu');
      await page.keyboard.press('Escape');
      await page.locator('#h5-line-collapse').waitFor({ state: 'hidden' });

      // Saved commands: the list opens above the line; a command keeps the line open with the focus in it.
      await openMenu(page);
      await page.locator('#h5-line-commands').click();
      await page.locator('.h5-add-menu').waitFor();
      const list = await rect(page, '.h5-add-menu');
      const band = await rect(page, '#h5-bottom');
      assert.ok(list.bottom <= band.top + 0.5 && list.left >= band.left - 0.5 && list.right <= band.right + 0.5 && list.top >= 0, `above the line (${JSON.stringify({ list, band })})`);
      await page.keyboard.press('Escape');
      await page.locator('.h5-add-menu').waitFor({ state: 'detached' });
      assert.equal((await place(page)).mode, 'open', 'the first Escape closes the list only');
      await openMenu(page);
      await page.locator('#h5-line-commands').click();
      await page.locator('.h5-add-menu-command', { hasText: '/compact' }).first().click();
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('/compact')));
      await focusIs(page, 'field');

      // Upload: the file picker; Docs and Recent sessions: the same actions as their buttons.
      await openMenu(page);
      const chooser = page.waitForEvent('filechooser', { timeout: 4000 }).catch(() => null);
      await page.evaluate(() => { window.picked = 0; document.getElementById('h5-image-picker').addEventListener('click', () => { window.picked += 1; }); });
      await page.locator('#h5-line-image').click();
      await page.waitForFunction(() => window.picked === 1);
      await chooser;
      await page.evaluate(() => { window.called = []; const actions = window.H5UI.actions || (window.H5UI.ui && window.H5UI.ui.actions); window.acts = actions; });
      await openMenu(page);
      await page.locator('#h5-line-recent').click();
      await page.locator('#h5-switcher').waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      await page.locator('#h5-switcher').waitFor({ state: 'hidden' });
      await openMenu(page);
      await page.locator('#h5-line-docs').click();
      await page.waitForFunction(() => Boolean(window.H5UI.get().design && window.H5UI.get().design.open));
      await context.close();

      // Translate and send from the right click menu, and Collapse.
      const again = await openPage(browser, server);
      await ontoPrompt(again.page);
      await modeIs(again.page, 'open');
      await settle(again.page);
      await again.page.keyboard.type('raw text');
      await openMenu(again.page);
      await again.page.locator('#h5-translate-button').click();
      await again.page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('Translated text')));
      await openMenu(again.page);
      await again.page.locator('#h5-line-collapse').click();
      await modeIs(again.page, 'collapsed');
      await again.context.close();
    }

    // ── Voice: hold the mic and release to send, release far from it, a short click, Ctrl+', the menu, a blocked microphone ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      await ontoPrompt(page);
      await modeIs(page, 'open');
      await settle(page);
      await ontoPrompt(page);
      const before = (await resizesOf(page)).length;
      const mic = await rect(page, '#h5-line-mic');
      const line = await rect(page, '#h5-translate');
      assert.ok(mic.top >= line.top - 0.5 && mic.bottom <= line.bottom + 0.5 && line.right - mic.right < 8, 'the mic is at the right end, inside the row');
      assert.equal(await page.locator('#h5-line-mic').getAttribute('title'), 'Voice input: click or hold to speak');
      const holdMic = async () => {
        const at = centre(await rect(page, '#h5-line-mic'));
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.waitForFunction(() => /^Listening 0:0\d · release to send$/.test(document.querySelector('.h5-ib-caption')?.textContent || ''), null, { timeout: 8000 });
        await page.waitForTimeout(500);
        return at;
      };
      const said = text => page.evaluate(words => window.speech.at(-1).emit(JSON.stringify({ header: { event: 'result-generated' }, payload: { output: { sentence: { text: words, sentence_id: 1, sentence_end: false } } } })), text);

      // Held: recording; released on the icon: waits for the last words, then sends as spoken with what was typed, without a translation.
      await page.keyboard.type('typed ');
      await holdMic();
      await said('and spoken');
      await inputIs(page, 'typed and spoken');
      assert.equal(await page.locator('#h5-line-mic').getAttribute('data-state'), 'on');
      assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('h5-line-mic'), '::before').backgroundColor), 'rgb(244, 67, 54)', 'a solid disc in the error colour');
      assert.equal(await page.locator('.vi-wave:visible').count(), 0, 'no floating wave over the hidden button');
      const text = await rect(page, '#h5-translate-input');
      const words = await rect(page, '.h5-ib-caption');
      assert.ok(text.right <= words.left + 0.5, 'the draft never runs under the caption');
      await shot(page, 'listening');
      await page.evaluate(() => { window.lastWords = 'and spoken words'; });
      await page.mouse.up();
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('typed and spoken words')), null, { timeout: 8000 });
      assert.deepEqual(server.translations, [], 'sent as spoken, and the words still being recognised are not lost');
      await inputIs(page, '');

      // Released far from the icon and from every bubble: the recording stops, nothing is sent, the text stays.
      // (The bubbles and each outcome: scripts/test-h5-voice-bubbles-browser.cjs.)
      await page.keyboard.type('typed before ');
      await page.evaluate(() => { window.lastWords = 'thrown away'; });
      const at = await holdMic();
      await said('thrown');
      await inputIs(page, 'typed before thrown');
      await page.mouse.move(at.x - 400, at.y + 60, { steps: 4 });
      await page.waitForFunction(() => document.querySelector('.h5-ib-caption')?.textContent === 'Release: nothing is sent, the text stays');
      await page.mouse.up();
      await inputIs(page, 'typed before thrown away');
      await page.waitForFunction(() => !document.querySelector('.h5-ib-caption'));
      assert.equal((await sentOf(page)).filter(item => item.includes('thrown')).length, 0, 'nothing was sent');
      assert.equal(server.translations.length, 0);

      // Escape while holding does the same.
      await page.evaluate(() => { document.getElementById('h5-translate-input').value = ''; window.lastWords = 'escaped'; });
      await holdMic();
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await inputIs(page, 'escaped');
      assert.equal(server.translations.length, 0);
      assert.equal((await place(page)).mode, 'open', 'and the line stays open');

      // A short click starts a hands-free recording, as Ctrl+' does; Escape stops it and nothing is sent.
      await page.evaluate(() => { document.getElementById('h5-translate-input').value = 'still here'; window.lastWords = ''; });
      await page.locator('#h5-line-mic').click({ delay: 60 });
      await page.waitForFunction(() => /^Listening 0:0\d · Esc to stop$/.test(document.querySelector('.h5-ib-caption')?.textContent || ''), null, { timeout: 8000 });
      await page.locator('.h5-voice-choices[data-phase="tap"]').waitFor({ timeout: 5000 });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.h5-ib-caption'));
      assert.equal(await page.inputValue('#h5-translate-input'), 'still here');
      assert.equal(server.translations.length, 0);
      assert.equal((await place(page)).mode, 'open');

      // Ctrl+' from the folded line: opens it and listens; Esc stops only; the next Esc folds.
      await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await settle(page);
      await page.evaluate(() => { window.lastWords = 'free speech'; });
      const typed = (await sentOf(page)).length;
      await page.keyboard.press('Control+\'');
      await modeIs(page, 'open');
      await page.waitForFunction(() => /^Listening 0:0\d · Esc to stop$/.test(document.querySelector('.h5-ib-caption')?.textContent || ''), null, { timeout: 8000 });
      await focusIs(page, 'field');
      assert.equal((await sentOf(page)).length, typed, 'the terminal got nothing from the shortcut');
      await page.keyboard.press('Escape');
      await inputIs(page, 'free speech');
      assert.equal((await place(page)).mode, 'open', 'the first Escape stops listening only');
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await settle(page);

      // Ctrl+' again stops; Enter while listening waits for the finish and sends as spoken, Alt+Enter translates and sends.
      await page.keyboard.press('Control+;');
      await modeIs(page, 'open');
      await settle(page);
      await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.value = ''; window.lastWords = 'stopped by key'; });
      await page.keyboard.press('Control+\'');
      await page.waitForFunction(() => document.querySelector('.h5-ib-caption')?.textContent.startsWith('Listening'), null, { timeout: 8000 });
      await page.waitForTimeout(300);
      await page.keyboard.press('Control+\'');
      await inputIs(page, 'stopped by key');
      assert.equal(server.translations.length, 0, 'stopping sends nothing');
      await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.value = ''; window.lastWords = 'sent by enter'; });
      await openMenu(page);
      await page.locator('#h5-line-voice').click();
      await page.waitForFunction(() => document.querySelector('.h5-ib-caption')?.textContent.startsWith('Listening'), null, { timeout: 8000 });
      await page.waitForTimeout(300);
      await openMenu(page);
      assert.match(await page.locator('#h5-line-voice').innerText(), /Stop voice input/);
      await page.keyboard.press('Escape');
      await page.locator('#h5-line-collapse').waitFor({ state: 'hidden' });
      await page.locator('#h5-translate-input').focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('sent by enter')), null, { timeout: 8000 });
      assert.equal(server.translations.length, 0, 'Enter sends as spoken, without a translation');
      await inputIs(page, '');
      await page.evaluate(() => { window.lastWords = 'sent by alt enter'; });
      await page.locator('#h5-translate-input').focus();
      await page.keyboard.press('Control+\'');
      await page.waitForFunction(() => document.querySelector('.h5-ib-caption')?.textContent.startsWith('Listening'), null, { timeout: 8000 });
      await page.waitForTimeout(300);
      await page.keyboard.press('Alt+Enter');
      await page.waitForFunction(() => window.sockets.at(-1).sent.filter(item => item.includes('Translated text')).length >= 1, null, { timeout: 8000 });
      assert.deepEqual(server.translations, ['sent by alt enter'], 'Alt+Enter translates and sends');

      // A blocked microphone: told in the line, gone at the next key.
      // (The microphone kept ready from the recording before is let go first, or no new one would be asked for.)
      await page.evaluate(() => { window.VoiceInput.setStayReady(false); window.denyMic = true; });
      await page.locator('#h5-line-mic').click({ delay: 400 });
      await page.waitForFunction(() => document.querySelector('.h5-ib-caption[data-kind="error"]'), null, { timeout: 5000 });
      assert.equal(await caption(page), 'Microphone blocked. Allow it in the browser\'s site settings.');
      assert.equal(await page.locator('#h5-line-mic').getAttribute('data-state'), 'off');
      await shot(page, 'blocked');
      await page.locator('#h5-translate-input').focus();
      await page.keyboard.press('a');
      await page.waitForFunction(() => !document.querySelector('.h5-ib-caption'));
      assert.equal((await resizesOf(page)).length, before, 'voice sends no resize');
      await context.close();
    }

    // ── Voice with Tencent Cloud as the engine: hold and release sends what the service says last; a refusal is told ──
    {
      const server = { translations: [], question: null, tencent: true };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      await ontoPrompt(page);
      await modeIs(page, 'open');
      await settle(page);
      await page.evaluate(() => { window.lastWords = 'from tencent'; });
      const at = centre(await rect(page, '#h5-line-mic'));
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.waitForFunction(() => /release to send$/.test(document.querySelector('.h5-ib-caption')?.textContent || ''), null, { timeout: 8000 });
      await page.waitForTimeout(500);
      await page.evaluate(() => window.speech.at(-1).emit(JSON.stringify({ code: 0, result: { voice_text_str: 'from', slice_type: 1, index: 0 } })));
      await inputIs(page, 'from');
      await page.mouse.up();
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('from tencent')), null, { timeout: 8000 });
      assert.deepEqual(server.translations, [], 'the last result is waited for and sent as spoken');
      assert.equal(await page.evaluate(() => window.speech.at(-1).url), 'wss://asr.cloud.tencent.com/asr/v2/1250000000?signature=s', 'the signed address as it is');
      const frames = await page.evaluate(() => window.speech.at(-1).sent);
      assert.ok(frames.length > 2 && frames.at(-1) === '{"type":"end"}', 'audio frames, then the end');
      await page.evaluate(() => { window.tencentCode = 4003; });
      await page.locator('#h5-line-mic').click({ delay: 500 });
      // Told as a notice of the page, like every other error of the service.
      await page.getByText('Speech recognition is not enabled for this Tencent Cloud account', { exact: false }).first().waitFor({ timeout: 8000 });
      assert.equal(await page.locator('#h5-line-mic').getAttribute('data-state'), 'idle');
      await context.close();
    }

    // ── Another session while the mic is held: the bubbles go, the recording stops, nothing is sent anywhere ──
    // (The bubbles themselves: scripts/test-h5-voice-bubbles-browser.cjs.)
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      await ontoPrompt(page);
      await modeIs(page, 'open');
      await settle(page);
      await page.evaluate(() => { window.lastWords = 'never sent'; });
      const at = centre(await rect(page, '#h5-line-mic'));
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.locator('[data-voice-bubble]').first().waitFor({ timeout: 8000 });
      await page.waitForTimeout(400);
      const to = centre(await rect(page, '[data-voice-bubble="spoken-send"]'));
      await page.mouse.move(to.x, to.y, { steps: 5 });
      await page.locator('[data-voice-bubble="spoken-send"][data-chosen]').waitFor({ timeout: 3000 });
      await page.evaluate(() => [...document.querySelectorAll('#h5-tasks .h5-terminal-main')].find(node => node.textContent.includes('Shell 1')).click());
      await page.locator('.h5-voice-choices').waitFor({ state: 'detached', timeout: 5000 });
      await page.mouse.move(at.x, at.y);
      await page.mouse.up();
      await page.waitForTimeout(800);
      const all = (await page.evaluate(() => window.sockets.flatMap(socket => socket.sent))).filter(item => !item.startsWith('{')).join('|');
      assert.doesNotMatch(all, /never sent/);
      assert.deepEqual(server.translations, []);
      await context.close();
    }

    // ── Motion: only a fade, also with reduced motion ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { reduced: true });
      await ontoPrompt(page);
      await page.locator('#h5-row-prompt').click();
      await modeIs(page, 'collapsed');
      await page.locator('#h5-row-prompt').click();
      await modeIs(page, 'open');
      // motion.mjs keeps a fade short with reduced motion and plays nothing that moves or scales.
      assert.equal(await page.evaluate(() => document.getAnimations().filter(animation => animation.id.startsWith('h5-motion:input-block')).some(animation => (animation.effect.getKeyframes() || []).some(frame => frame.transform && frame.transform !== 'none'))), false, 'nothing moves');
      await focusIs(page, 'field');
      await context.close();
    }

    // ── A plain shell: folded on a new page, so it works as a plain terminal; opened, the same row on the shell's own prompt ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { terminal: 'Shell 1', storage: CLEAR });
      await claudeOn(page);
      const resizes = (await resizesOf(page)).length;
      const under = await drawShell(page);
      await modeIs(page, 'collapsed');
      const hit = () => page.evaluate(() => { const b = document.getElementById('h5-bottom').getBoundingClientRect(); return document.elementFromPoint(b.left + 30, b.top + b.height / 2)?.closest('#h5-translate') ? 'field' : 'terminal'; });
      assert.equal(await hit(), 'terminal', 'no row and no hint are drawn');
      await focusIs(page, 'terminal');
      let from = (await sentOf(page)).length;
      await page.keyboard.press('x');
      await page.keyboard.press('Tab');
      await page.waitForFunction(count => window.sockets.at(-1).sent.slice(count).join('|') === 'x|\t', from);
      await shot(page, 'shell-folded');
      // A command comes and goes: still folded, the keyboard still the terminal's.
      await runCommand(page);
      await modeIs(page, 'none');
      await drawShell(page);
      await modeIs(page, 'collapsed');
      await focusIs(page, 'terminal');
      assert.equal((await promptOf(page)).label, 'Use the input line');
      // Ctrl+; opens the row with the focus in the field.
      await page.keyboard.press('Control+;');
      await modeIs(page, 'open');
      await focusIs(page, 'field');
      await onPrompt(page, under);
      const screen = await screenOf(page);
      const cell = (screen.right - screen.left) / await page.evaluate(() => window.terms.at(-1).cols);
      const row = await place(page);
      near(row.b.height, screen.cell, 0.6, 'one terminal row');
      near(row.b.left, screen.left + SHELL_PROMPT.length * cell, 1, 'where the shell\'s input begins');
      near(row.b.right, row.a.right, 1, 'to the right edge');
      assert.equal(await hit(), 'field', 'our field lies on the input line');
      await page.waitForTimeout(600); // the row has faded in
      await shot(page, 'shell-row');
      await page.keyboard.type('git status');
      from = (await sentOf(page)).length;
      await page.keyboard.press('Enter');
      await page.waitForFunction(count => window.sockets.at(-1).sent.slice(count).includes('\r'), from);
      assert.deepEqual((await sentOf(page)).slice(from).filter(item => !item.startsWith('{')), ['git status', '\r']);
      // A command that is back at once does not make the row blink.
      await page.evaluate(() => { window.modes = []; new MutationObserver(() => window.modes.push(document.getElementById('h5-bottom').getAttribute('data-block'))).observe(document.getElementById('h5-bottom'), { attributes: true, attributeFilter: ['data-block'] }); });
      await runCommand(page);
      await page.waitForTimeout(60);
      await drawShell(page);
      await page.waitForTimeout(350);
      assert.equal(await page.evaluate(() => window.modes.includes('none')), false, 'no blink');
      // A command that runs takes the row away; the keys are the terminal's, and the row comes back open with the focus in the field.
      await runCommand(page);
      await modeIs(page, 'none');
      await focusIs(page, 'terminal');
      from = (await sentOf(page)).length;
      await page.keyboard.press('Control+c');
      await page.waitForFunction(count => window.sockets.at(-1).sent.slice(count).includes('\u0003'), from);
      await shot(page, 'shell-running');
      await drawShell(page);
      await modeIs(page, 'open');
      await onPrompt(page, under);
      await focusIs(page, 'field');
      // A full-screen program has no row, also when its screen looks like a prompt.
      await page.evaluate(() => new Promise(done => window.terms.at(-1).write('\x1b[?1049h\x1b[2J\x1b[3;1H$ ', done)));
      await modeIs(page, 'none');
      await page.evaluate(() => new Promise(done => window.terms.at(-1).write('\x1b[?1049l', done)));
      await drawShell(page);
      await modeIs(page, 'open');
      assert.equal((await resizesOf(page)).length, resizes, 'no PTY resize');
      // Voice by Ctrl+' with the row folded: the row opens, the listening line shows and the recording's message is in the row.
      await page.locator('#h5-translate-input').click();
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await focusIs(page, 'terminal');
      await page.keyboard.press("Control+'");
      await modeIs(page, 'open');
      await page.waitForFunction(() => document.querySelector('.h5-ib-caption[data-kind="listening"]'), null, { timeout: 5000 });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.getElementById('h5-voice').voiceInput.state === 'idle' && !document.querySelector('.h5-ib-caption'), null, { timeout: 10000 });
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await focusIs(page, 'terminal');
      await page.evaluate(() => { window.VoiceInput.setStayReady(false); window.denyMic = true; });
      await page.keyboard.press("Control+'");
      await modeIs(page, 'open');
      await page.locator('.h5-ib-caption[data-kind="error"]').waitFor({ state: 'visible' });
      // While a command runs no row is drawn: the message is the page's own notice.
      await runCommand(page);
      await modeIs(page, 'none');
      await focusIs(page, 'terminal');
      await page.keyboard.press("Control+'");
      await page.getByText('Microphone', { exact: false }).locator('visible=true').first().waitFor();
      await page.evaluate(() => { window.denyMic = false; });
      await drawShell(page);
      await modeIs(page, 'open');
      // The Claude session has its own state: open; folding it there leaves the shell's row open.
      await page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Claude 1' }).click();
      await page.waitForFunction(() => document.getElementById('h5-session-name').textContent === 'Claude 1');
      await page.waitForFunction(() => window.sockets.at(-1).readyState === 1);
      await page.evaluate(() => window.sockets.at(-1).emit(JSON.stringify({ type: 'history', data: 'ready $ ', cols: 80, rows: 24 })));
      await page.waitForTimeout(300);
      await ontoPrompt(page);
      await focusIs(page, 'field');
      await page.locator('#h5-row-prompt').click();
      await modeIs(page, 'collapsed');
      await page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Shell 1' }).click();
      await modeIs(page, 'open');
      // Esc folds the shell's row and the focus is in the terminal.
      await page.locator('#h5-translate-input').click();
      await page.keyboard.press('Escape');
      await modeIs(page, 'collapsed');
      await focusIs(page, 'terminal');
      // And the other way round: Claude's row opened again, the shell's stays folded, never drawn open on the way.
      await page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Claude 1' }).click();
      await modeIs(page, 'collapsed');
      await page.locator('#h5-row-prompt').click();
      await modeIs(page, 'open');
      await page.evaluate(() => { window.modes = []; new MutationObserver(() => window.modes.push(document.getElementById('h5-bottom').getAttribute('data-block'))).observe(document.getElementById('h5-bottom'), { attributes: true, attributeFilter: ['data-block'] }); });
      await page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Shell 1' }).click();
      await modeIs(page, 'collapsed');
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => window.modes.includes('open')), false, 'no frame of the Claude session\'s open row');
      await context.close();
    }

    // ── Chinese, and a narrow window: the same row ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { locale: 'zh-CN', storage: { 'ta-lang': 'zh' }, viewport: { width: 540, height: 720 } });
      await ontoPrompt(page);
      const screen = await screenOf(page);
      const row = await place(page);
      near(row.b.height, screen.cell, 0.6, 'one row in a 540px window');
      near(row.b.left, screen.left + 2 * (screen.right - screen.left) / await page.evaluate(() => window.terms.at(-1).cols), 0.6, 'after Claude\'s mark');
      const words = await page.evaluate(() => ({ hint: document.getElementById('h5-translate-input').placeholder, mark: document.getElementById('h5-row-prompt').getAttribute('aria-label'), mic: document.getElementById('h5-line-mic').getAttribute('aria-label') }));
      assert.ok(/[\u4e00-\u9fff]/.test(words.hint) && /[\u4e00-\u9fff]/.test(words.mark) && /[\u4e00-\u9fff]/.test(words.mic), `Chinese names (${JSON.stringify(words)})`);
      assert.ok(await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); return input.scrollWidth <= input.clientWidth + 1; }), 'the hint fits the row');
      await page.keyboard.type('\u4f60\u597d\uff0c\u4e16\u754c');
      near((await place(page)).b.height, screen.cell, 0.6, 'Chinese text keeps the row one row high');
      await shot(page, 'chinese-narrow');
      await page.locator('#h5-row-prompt').click();
      await modeIs(page, 'collapsed');
      assert.ok(/[\u4e00-\u9fff]/.test((await promptOf(page)).label));
      await context.close();
    }

    // ── The switch "Input line over the prompt" in the More menu: off keeps the classic bottom bar, on brings the row back ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: { 'h5-input-block': 'off' } });
      await page.waitForTimeout(300);
      await drawFooter(page, 0);
      await page.waitForTimeout(200);
      const off = await page.evaluate(() => { const bar = document.getElementById('h5-bottom'); return { block: bar.getAttribute('data-block'), single: bar.hasAttribute('data-single'), height: bar.getBoundingClientRect().height, mark: document.querySelectorAll('#h5-row-prompt').length, send: document.getElementById('h5-translate-send').textContent }; });
      assert.deepEqual([off.block, off.single, off.mark, off.send], [null, true, 0, 'Send'], 'the classic bar');
      near(off.height, 57, 1, 'its 56px row');
      await page.locator('#h5-header-more').click();
      const item = page.locator('#h5-input-block');
      await item.waitFor({ state: 'visible' });
      assert.equal(await item.textContent(), 'Input line over the prompt');
      assert.equal(await item.getAttribute('aria-checked'), 'false');
      await item.click();
      assert.equal(await item.getAttribute('aria-checked'), 'true');
      await page.keyboard.press('Escape');
      await modeIs(page, 'open');
      assert.equal(await page.evaluate(() => localStorage.getItem('h5-input-block')), null, 'on is the default: nothing is stored');
      await page.locator('#h5-header-more').click();
      await item.click();
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.getElementById('h5-bottom').hasAttribute('data-block'));
      assert.equal(await page.evaluate(() => localStorage.getItem('h5-input-block')), 'off');
      await context.close();
    }

    // ── Another screen in the prompt's place (background tasks, a picker): no row, the keys go to the terminal; the row is back with the draft and the focus ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      const ask = asker(page, server);
      await ontoPrompt(page);
      await page.locator('#h5-translate-input').click();
      await page.keyboard.type('half a thought');
      await focusIs(page, 'field');
      await drawList(page);
      await modeIs(page, 'none');
      assert.equal((await promptOf(page)).hidden, true, 'no mark over the list');
      await focusIs(page, 'terminal', 'the focus is in the terminal');
      const sent = (await sentOf(page)).length;
      await page.keyboard.press('ArrowDown');
      await page.waitForFunction(count => window.sockets.at(-1).sent.slice(count).some(item => item.includes('[B')), sent);
      await page.keyboard.press('Control+;');
      await focusIs(page, 'terminal', 'no row to bring back');
      assert.equal(await page.locator('#h5-float-ask').count(), 0, 'a computer has a keyboard');
      await shot(page, 'background-tasks');
      let under = await drawFooter(page, 0);
      await modeIs(page, 'open');
      await onPrompt(page, under);
      await inputIs(page, 'half a thought');
      await focusIs(page, 'field', 'back with the focus it had');
      await shot(page, 'background-tasks-closed');

      // One frame without a prompt row hides nothing.
      await page.evaluate(() => {
        window.modes = [];
        const bar = document.getElementById('h5-bottom');
        new MutationObserver(() => window.modes.push(bar.getAttribute('data-block'))).observe(bar, { attributes: true, attributeFilter: ['data-block'] });
      });
      await drawList(page);
      await page.waitForFunction(() => window.H5UI.get().terminalPromptGone === true);
      await drawFooter(page, 0);
      await page.waitForTimeout(600);
      assert.deepEqual(await page.evaluate(() => window.modes), [], 'the row did not blink');
      await focusIs(page, 'field');

      // The focus was in the terminal: the row comes back without taking it.
      await page.evaluate(() => window.terms.at(-1).focus());
      await drawList(page);
      await modeIs(page, 'none');
      await drawFooter(page, 0);
      await modeIs(page, 'open');
      await page.waitForTimeout(300);
      await focusIs(page, 'terminal', 'it did not have the focus');

      // A dialog of Claude's is both a question and a screen without a prompt: back only when the prompt is.
      await page.locator('#h5-translate-input').click();
      await drawList(page);
      await modeIs(page, 'none');
      await ask('select');
      await ask(null);
      await page.waitForTimeout(500);
      assert.equal((await place(page)).mode, 'none', 'answered, but the prompt is not back yet');
      under = await drawFooter(page, 0);
      await modeIs(page, 'open');
      await focusIs(page, 'field');

      // Folded: no prompt row, no mark; it comes back folded.
      await page.locator('#h5-row-prompt').click();
      await modeIs(page, 'collapsed');
      await drawList(page);
      await modeIs(page, 'none');
      assert.equal((await promptOf(page)).hidden, true);
      await drawFooter(page, 0);
      await modeIs(page, 'collapsed');
      await page.locator('#h5-row-prompt').click();
      await modeIs(page, 'open');

      // Scrolled back into the history the prompt is still there: the row stays. Away, then scrolled back: it stays away.
      await page.evaluate(() => new Promise(done => window.terms.at(-1).write(`\x1b[2J${Array.from({ length: 80 }, (_, i) => `output ${i}`).join('\r\n')}\r\n`, done)));
      under = await drawFooter(page, 0);
      await onPrompt(page, under);
      await page.evaluate(() => window.terms.at(-1).scrollLines(-30));
      await page.waitForTimeout(600);
      assert.equal((await place(page)).mode, 'open', 'scrolled back, it stays');
      await page.evaluate(() => window.terms.at(-1).scrollToBottom());
      await drawList(page);
      await modeIs(page, 'none');
      await page.evaluate(() => window.terms.at(-1).scrollLines(-30));
      await page.waitForTimeout(600);
      assert.equal((await place(page)).mode, 'none', 'scrolled back from the list');
      await context.close();
    }

    // ── The older boxed input, and a list that hides the cursor ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      await claudeOn(page);
      const under = await drawBoxed(page);
      await modeIs(page, 'open');
      await onPrompt(page, under);
      await drawList(page);
      await modeIs(page, 'none');
      // The boxed screen again with the cursor hidden and parked at the bottom, as an older Claude Code leaves it: its box is still its input.
      await drawBoxed(page);
      await page.evaluate(() => new Promise(done => window.terms.at(-1).write(`\x1b[?25l\x1b[${window.terms.at(-1).rows};1H`, done)));
      await modeIs(page, 'open');
      await onPrompt(page, under);
      await context.close();
    }

    // ── A dialog's free-text field ──
    {
      const server = { translations: [], question: null };
      const { context, page } = await openPage(browser, server, { storage: CLEAR });
      await claudeOn(page);
      await dialogField(page, { ask: asker(page, server) });
      // Up in an empty box on the field moves the highlight, in the terminal.
      await drawDialog(page, true);
      await modeIs(page, 'open');
      await page.locator('#h5-translate-input').fill('');
      await page.locator('#h5-translate-input').click();
      const before = (await sentOf(page)).length;
      await page.keyboard.press('ArrowUp');
      await page.waitForFunction(count => window.sockets.at(-1).sent.slice(count).some(item => item.includes('[A')), before, { timeout: 3000 });
      // A draft that wraps on the field: the lines under its first one cover the whole width, with no rule.
      await page.locator('#h5-translate-input').fill('a long answer of my own that says which of the two I would take and why, '.repeat(3));
      await page.waitForFunction(() => document.getElementById('h5-bottom').getAttribute('data-grown') === 'option');
      const wrapped = await page.evaluate(() => { const bar = document.getElementById('h5-bottom'); const box = bar.getBoundingClientRect(); const drawn = document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect(); const cell = drawn.height / window.terms.at(-1).rows; const hit = y => (document.elementFromPoint(drawn.left + 3, y)?.closest('#h5-bottom') ? 'row' : 'terminal'); return [hit(box.top + cell / 2), hit(box.top + 1.5 * cell), hit(box.top - cell / 2), getComputedStyle(bar, '::before').content]; });
      assert.deepEqual(wrapped, ['terminal', 'row', 'terminal', 'none']);
      await shot(page, 'dialog-field-wrapped');
      await page.locator('#h5-translate-input').fill('');
      await page.waitForFunction(() => !document.getElementById('h5-bottom').hasAttribute('data-grown'));
      // A permission dialog after Tab (made-up text): the field is what follows "No, ", and that label stays the terminal's.
      await page.evaluate(() => new Promise(done => {
        const term = window.terms.at(-1);
        const rows = ['\u2500'.repeat(term.cols - 1), '  Run command', '', '    npm test', '', '  Do you want to proceed?', '    1. Yes', "    2. Yes, and don't ask again", ' \u276f 3. \x1b[38;5;153mNo, \x1b[39m\x1b[2mand tell Claude what to do differently\x1b[22m', '', '  Esc to cancel'];
        const top = term.rows - rows.length + 1;
        term.write(`\x1b[?25l\x1b[2J\x1b[${top};1H${rows.join('\r\n')}\x1b[${top + 8};11H\x1b[?25h`, done);
      }));
      await modeIs(page, 'open');
      await onPrompt(page, 2);
      const screen = await screenOf(page);
      const cell = (screen.right - screen.left) / await page.evaluate(() => window.terms.at(-1).cols);
      await page.waitForFunction(x => Math.abs(document.getElementById('h5-bottom').getBoundingClientRect().left - x) < 1, screen.left + 10 * cell, { timeout: 4000 }); // after "No, "
      assert.deepEqual(await around(page), { left: 'terminal', above: 'terminal', below: 'terminal' });
      await shot(page, 'dialog-permission');
      await context.close();
    }

    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('input row (computer) browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
