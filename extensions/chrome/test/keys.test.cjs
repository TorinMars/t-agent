// The key events of the debugger (extensions/chrome/keys.js, "Keys, typing, pasting and focus" in docs/design/browser-extension.md).
const { test } = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../keys.js');

test('a printable key carries code, text and unmodifiedText; the keyUp carries the same code', async () => {
  const { keyParams } = await load();
  assert.deepEqual(keyParams('a', [], false), {
    down: { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 0, windowsVirtualKeyCode: 65, text: 'a', unmodifiedText: 'a' },
    up: { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 0, windowsVirtualKeyCode: 65 },
  });
  // A capital letter and a shifted symbol carry Shift, as a keyboard does; unmodifiedText is the key without it.
  const capital = keyParams('A', [], false);
  assert.equal(capital.down.key, 'A');
  assert.equal(capital.down.text, 'A');
  assert.equal(capital.down.unmodifiedText, 'a');
  assert.equal(capital.down.modifiers, 8);
  assert.deepEqual([keyParams('a', ['Shift'], false).down.key, keyParams('a', ['Shift'], false).down.text], ['A', 'A']);
  const bang = keyParams('!', [], false).down;
  assert.deepEqual([bang.code, bang.windowsVirtualKeyCode, bang.text, bang.unmodifiedText, bang.modifiers], ['Digit1', 49, '!', '1', 8]);
  const digit = keyParams('7', [], false).down;
  assert.deepEqual([digit.code, digit.windowsVirtualKeyCode, digit.text], ['Digit7', 55, '7']);
  // Punctuation has its own virtual key code; the old fallback gave '.' the code of Delete.
  const dot = keyParams('.', [], false).down;
  assert.deepEqual([dot.code, dot.windowsVirtualKeyCode, dot.text], ['Period', 190, '.']);
  const question = keyParams('?', [], false).down;
  assert.deepEqual([question.code, question.windowsVirtualKeyCode, question.text, question.unmodifiedText], ['Slash', 191, '?', '/']);
  assert.deepEqual([keyParams(' ', [], false).down.code, keyParams('Space', [], false).down.key], ['Space', ' ']);
});

test('named keys: code, virtual key code, Enter types a line break, aliases and case are accepted', async () => {
  const { keyParams } = await load();
  const enter = keyParams('Enter', [], false);
  assert.deepEqual(enter.down, { type: 'keyDown', key: 'Enter', code: 'Enter', modifiers: 0, windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
  const tab = keyParams('Tab', [], false);
  assert.deepEqual([tab.down.type, tab.down.code, tab.down.windowsVirtualKeyCode, tab.down.text], ['rawKeyDown', 'Tab', 9, undefined], 'Tab types nothing');
  for (const [given, key, code, vk] of [['esc', 'Escape', 'Escape', 27], ['escape', 'Escape', 'Escape', 27], ['backspace', 'Backspace', 'Backspace', 8], ['del', 'Delete', 'Delete', 46], ['up', 'ArrowUp', 'ArrowUp', 38], ['ArrowLeft', 'ArrowLeft', 'ArrowLeft', 37], ['pagedown', 'PageDown', 'PageDown', 34], ['f5', 'F5', 'F5', 116], ['return', 'Enter', 'Enter', 13]]) {
    const { down } = keyParams(given, [], false);
    assert.deepEqual([down.key, down.code, down.windowsVirtualKeyCode], [key, code, vk], given);
  }
  // A character no key makes: only the character.
  const han = keyParams('\u4e2d', [], false).down;
  assert.deepEqual([han.key, han.code, han.text], ['\u4e2d', undefined, '\u4e2d']);
});

test('a shortcut types nothing; on macOS the editing shortcuts carry their commands', async () => {
  const { keyParams } = await load();
  const meta = (key, mods = []) => keyParams(key, ['Meta', ...mods], true).down;
  assert.deepEqual(meta('a'), { type: 'rawKeyDown', key: 'a', code: 'KeyA', modifiers: 4, windowsVirtualKeyCode: 65, commands: ['selectAll'] });
  assert.deepEqual(meta('z').commands, ['undo']);
  assert.deepEqual(meta('z', ['Shift']).commands, ['redo']);
  assert.equal(meta('z', ['Shift']).modifiers, 12);
  for (const [key, command] of [['c', 'copy'], ['x', 'cut'], ['v', 'paste']]) assert.deepEqual(meta(key).commands, [command], key);
  assert.equal(meta('a').text, undefined);
  // Not on another platform, not with Control, not for other keys.
  assert.equal(keyParams('a', ['Meta'], false).down.commands, undefined);
  assert.equal(keyParams('a', ['Control'], true).down.commands, undefined);
  assert.equal(meta('q').commands, undefined);
  assert.equal(keyParams('a', ['Control'], false).down.type, 'rawKeyDown');
  assert.equal(keyParams('Enter', ['Shift'], true).down.modifiers, 8);
  assert.equal(keyParams('a', ['Alt'], true).down.text, undefined, 'Alt makes another character, not this one');
});

test('typingSteps: one key press per ASCII character, Enter and Tab for line breaks, a composition for the rest', async () => {
  const { typingSteps } = await load();
  const names = steps => steps.map(([method, params]) => (method === 'Input.dispatchKeyEvent' ? `${params.type}:${params.key}` : `${method.replace('Input.', '')}:${params.text}`));
  assert.deepEqual(names(typingSteps('Hi!', false)), ['keyDown:H', 'keyUp:H', 'keyDown:i', 'keyUp:i', 'keyDown:!', 'keyUp:!']);
  assert.deepEqual(names(typingSteps('a\nb\r\nc\td', false)), ['keyDown:a', 'keyUp:a', 'keyDown:Enter', 'keyUp:Enter', 'keyDown:b', 'keyUp:b', 'keyDown:Enter', 'keyUp:Enter', 'keyDown:c', 'keyUp:c', 'rawKeyDown:Tab', 'keyUp:Tab', 'keyDown:d', 'keyUp:d']);
  // A run of other characters is one composition, committed with insertText.
  const chinese = typingSteps('A\u4f60\u597d B', false);
  assert.deepEqual(names(chinese), ['keyDown:A', 'keyUp:A', 'imeSetComposition:\u4f60\u597d', 'insertText:\u4f60\u597d', 'keyDown: ', 'keyUp: ', 'keyDown:B', 'keyUp:B']);
  assert.deepEqual(chinese[2][1], { text: '\u4f60\u597d', selectionStart: 2, selectionEnd: 2 });
  // An emoji is two UTF-16 units: the selection counts them.
  assert.deepEqual(typingSteps('\u{1F600}', false)[0][1], { text: '\u{1F600}', selectionStart: 2, selectionEnd: 2 });
  assert.deepEqual(typingSteps('', false), []);
  // No `char` event: a keyDown with text makes the character by itself, a second one would type it twice.
  assert.equal(typingSteps('abc', false).some(([, params]) => params.type === 'char'), false);
});
