const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// A chat's text is the size of the terminal's ("The look" in docs/design/claude-chat-page.md): the theme holds the numbers of h5.js once more.
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('the chat and the terminal have text of one size', () => {
  const terminal = read('public/js/h5.js').match(/const terminalFontSize = \(\) => \(pointerMode\(\) \? (\d+) : (\d+)\);/);
  assert.ok(terminal, 'h5.js terminalFontSize');
  const chat = read('scripts/h5-shell/theme.mjs').match(/export const CHAT_SIZE = \{ pointer: (\d+), touch: (\d+) \};/);
  assert.ok(chat, 'theme.mjs CHAT_SIZE');
  assert.deepEqual(chat.slice(1), terminal.slice(1));
});
