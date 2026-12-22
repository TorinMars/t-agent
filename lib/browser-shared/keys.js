// Key events for the debugger ("Keys and typing" in docs/design/browser-extension.md). Pure: no chrome, no DOM, so the tests run it in Node.
// `keyParams` turns a key name and modifiers into the two Input.dispatchKeyEvent calls of one key press, `typingSteps` turns a text into the
// CDP calls that type it one character at a time (a keyboard for ASCII, an input-method composition for the rest).

const MODIFIER_BITS = Object.freeze({ Alt: 1, Control: 2, Meta: 4, Shift: 8 });
export const modifierBits = list => (Array.isArray(list) ? list : []).reduce((n, name) => n | (MODIFIER_BITS[name] || 0), 0);

// Whether the browser runs on macOS, where the editing shortcuts (Meta+A, Meta+Z ...) are commands of the menu, not of the key event.
export const isMac = () => /mac|darwin/i.test(String(globalThis.navigator?.userAgentData?.platform || globalThis.navigator?.platform || ''));

// name -> [Windows virtual key code, code, text]. `text` is what the key types on its own.
const NAMED = Object.freeze({
  Enter: [13, 'Enter', '\r'],
  Tab: [9, 'Tab'],
  Escape: [27, 'Escape'],
  Backspace: [8, 'Backspace'],
  Delete: [46, 'Delete'],
  Insert: [45, 'Insert'],
  Home: [36, 'Home'],
  End: [35, 'End'],
  PageUp: [33, 'PageUp'],
  PageDown: [34, 'PageDown'],
  ArrowLeft: [37, 'ArrowLeft'],
  ArrowUp: [38, 'ArrowUp'],
  ArrowRight: [39, 'ArrowRight'],
  ArrowDown: [40, 'ArrowDown'],
  ' ': [32, 'Space', ' '],
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, [112 + i, `F${i + 1}`]])),
});
// Other spellings of the same keys.
const ALIASES = Object.freeze({
  return: 'Enter', esc: 'Escape', del: 'Delete', space: ' ', spacebar: ' ', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  pgup: 'PageUp', pgdn: 'PageDown', pageup: 'PageUp', pagedown: 'PageDown', ins: 'Insert',
});
const CANONICAL = Object.freeze(Object.fromEntries(Object.keys(NAMED).filter(name => name !== ' ').map(name => [name.toLowerCase(), name])));
export const canonicalKey = key => {
  const text = String(key);
  if (NAMED[text]) return text;
  const lower = text.toLowerCase();
  return CANONICAL[lower] || ALIASES[lower] || text;
};

// A US keyboard: the key of a punctuation mark, its virtual key code and what it types with Shift.
const PUNCTUATION = Object.freeze({
  '`': ['Backquote', 192, '~'], '-': ['Minus', 189, '_'], '=': ['Equal', 187, '+'], '[': ['BracketLeft', 219, '{'], ']': ['BracketRight', 221, '}'],
  '\\': ['Backslash', 220, '|'], ';': ['Semicolon', 186, ':'], "'": ['Quote', 222, '"'], ',': ['Comma', 188, '<'], '.': ['Period', 190, '>'], '/': ['Slash', 191, '?'],
});
const SHIFT_DIGITS = ')!@#$%^&*(';
const SHIFTED = Object.freeze({
  ...Object.fromEntries(Object.entries(PUNCTUATION).map(([base, [, , shifted]]) => [shifted, base])),
  ...Object.fromEntries([...SHIFT_DIGITS].map((shifted, digit) => [shifted, String(digit)])),
});

// The editing commands of macOS: a key event does not edit there, the menu does. CDP takes them in `commands`.
const MAC_COMMANDS = Object.freeze({ a: 'selectAll', c: 'copy', x: 'cut', v: 'paste', z: 'undo' });

// One key press: { down, up }, the parameters of the keyDown (a rawKeyDown when the key types nothing) and of the keyUp.
// A character that needs Shift (a capital letter, `!`, `?`) carries it, as on a keyboard. `modifiers`: Alt, Control, Meta, Shift.
export function keyParams(key, modifiers = [], mac = isMac()) {
  const mods = Array.isArray(modifiers) ? modifiers : [];
  const chars = Array.from(String(key));
  let name = chars.length === 1 ? chars[0] : canonicalKey(key);
  let shift = mods.includes('Shift');
  const ctrl = mods.includes('Control');
  const meta = mods.includes('Meta');
  const alt = mods.includes('Alt');
  let code = '';
  let vk = 0;
  let text = '';
  let unmodified = '';
  const named = NAMED[name];
  if (named) {
    [vk, code] = named;
    text = named[2] || '';
    unmodified = text;
  } else if (Array.from(name).length === 1) {
    const ch = name;
    if (/^[a-z]$/i.test(ch)) {
      code = `Key${ch.toUpperCase()}`;
      vk = ch.toUpperCase().charCodeAt(0);
      if (ch !== ch.toLowerCase()) shift = true;
      name = shift ? ch.toUpperCase() : ch.toLowerCase();
      unmodified = ch.toLowerCase();
      text = name;
    } else if (/^[0-9]$/.test(ch)) {
      code = `Digit${ch}`;
      vk = 48 + Number(ch);
      unmodified = ch;
      if (shift) name = SHIFT_DIGITS[Number(ch)];
      text = name;
    } else if (PUNCTUATION[ch] || SHIFTED[ch]) {
      const base = PUNCTUATION[ch] ? ch : SHIFTED[ch];
      if (!PUNCTUATION[ch]) shift = true;
      if (PUNCTUATION[base]) {
        [code, vk] = PUNCTUATION[base];
        unmodified = base;
        name = shift ? PUNCTUATION[base][2] : base;
      } else {
        // A shifted digit symbol: the base is the digit.
        code = `Digit${base}`;
        vk = 48 + Number(base);
        unmodified = base;
        name = ch;
      }
      text = name;
    } else {
      // Any other character (a letter of another script, a symbol): no physical key, the character itself.
      unmodified = ch;
      text = ch;
    }
  }
  // A shortcut or Alt types nothing.
  if (ctrl || meta || alt) text = '';
  const bits = modifierBits(mods) | (shift ? MODIFIER_BITS.Shift : 0);
  const commands = mac && meta && !ctrl && !alt && Array.from(name).length === 1 ? MAC_COMMANDS[name.toLowerCase()] : null;
  const base = { key: name, ...(code ? { code } : {}), modifiers: bits, windowsVirtualKeyCode: vk };
  const command = commands === 'undo' && shift ? 'redo' : commands;
  return {
    down: {
      type: text ? 'keyDown' : 'rawKeyDown',
      ...base,
      ...(text ? { text, unmodifiedText: unmodified } : {}),
      ...(command ? { commands: [command] } : {}),
    },
    up: { type: 'keyUp', ...base },
  };
}

// The CDP calls that type `text` the way a person does: a character on the keyboard is a key press (keydown, keypress, input, keyup, once:
// a keyDown that carries `text` makes the character by itself, a separate `char` event would type it twice), a line break is Enter, a tab is
// Tab, and a run of other characters (Chinese, accented letters, emoji) is one input-method composition that is then committed.
// -> [[cdpMethod, params], ...]
export function typingSteps(text, mac = isMac()) {
  const steps = [];
  const chars = Array.from(String(text));
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (ch === '\r' && chars[i + 1] === '\n') continue;
    if (ch === '\n' || ch === '\r') {
      const { down, up } = keyParams('Enter', [], mac);
      steps.push(['Input.dispatchKeyEvent', down], ['Input.dispatchKeyEvent', up]);
    } else if (ch === '\t') {
      const { down, up } = keyParams('Tab', [], mac);
      steps.push(['Input.dispatchKeyEvent', down], ['Input.dispatchKeyEvent', up]);
    } else if (ch >= ' ' && ch <= '~') {
      const { down, up } = keyParams(ch, [], mac);
      steps.push(['Input.dispatchKeyEvent', down], ['Input.dispatchKeyEvent', up]);
    } else {
      let run = ch;
      while (i + 1 < chars.length && !(chars[i + 1] >= ' ' && chars[i + 1] <= '~') && chars[i + 1] !== '\n' && chars[i + 1] !== '\r' && chars[i + 1] !== '\t') run += chars[i += 1];
      const length = Array.from(run).reduce((n, c) => n + c.length, 0);
      steps.push(['Input.imeSetComposition', { text: run, selectionStart: length, selectionEnd: length }], ['Input.insertText', { text: run }]);
    }
  }
  return steps;
}
