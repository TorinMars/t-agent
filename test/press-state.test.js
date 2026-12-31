'use strict';
// A hand-made control shows its own press: the shared PRESS of the theme ("The browser's tap highlight" in docs/design/page-shell.md).
// A new pointer cursor in scripts/h5-shell fails this test until the table below says how a press on it shows.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const shell = path.join(root, 'scripts/h5-shell');

// How a press shows:
//   press         uses the shared PRESS of theme.mjs
//   ripple        built on, or inside, MUI's ButtonBase
//   own           a pressed state (or drag feedback) of its own
//   content       content that also takes a tap: it never tints
//   input         a native input
//   pointer-only  only a computer's mouse gets it
// Each row is [how, pointer cursors it declares in the file, what it is and, where it has no PRESS, why]. A row may declare none (its cursor comes
// from elsewhere, or it has no pointer cursor); it is listed to keep its choice.
const TABLE = {
  'AttentionDense.jsx': [['press', 1, '.h5-attention-second'], ['press', 1, '.h5-attention-updated']],
  'BackendBadge.jsx': [['press', 1, 'the backend badge, when it can be clicked']],
  'BrowserSites.jsx': [['press', 1, '.h5-browser-site']],
  'Form.jsx': [['press', 1, 'SwitchRow']],
  'Header.jsx': [['ripple', 2, 'the task name of the session header']],
  'InputLine.jsx': [['pointer-only', 1, 'the input line over the terminal prompt, a cursor under (pointer: fine) only']],
  'KeyboardSettings.jsx': [['press', 1, '.h5-radio-row'], ['press', 0, '.h5-key-try-key (its cursor is in the KEY of Osk.jsx)']],
  'Learn.jsx': [['content', 1, 'folded text that opens on a tap']],
  'LearnCoach.jsx': [['content', 0, 'the note text, which turns into a field']],
  'LearnListen.jsx': [['ripple', 1, '.h5-learn-listen-hit, inside a ButtonBase line']],
  'LinkedUpdates.jsx': [['press', 1, 'the label of a checkbox row in the update dialog']],
  'Mail.jsx': [['press', 0, '.h5-mail-attachment, a link drawn as a Pill (a plain element without onClick)']],
  'NavRail.jsx': [['ripple', 1, 'the badge, inside a rail button']],
  'Notice.jsx': [['pointer-only', 1, "a computer's notice card, never drawn for a finger"]],
  'Osk.jsx': [['own', 1, 'the keys of the keyboard ([data-down])']],
  'PrototypeEdit.jsx': [['input', 1, 'a colour input']],
  'PrototypeProperties.jsx': [['input', 2, 'colour inputs']],
  'SettingRows.jsx': [['press', 1, 'the row of SwitchSettingRow (a label)'], ['press', 1, 'ListRow that opens its details']],
  'StudyBubble.jsx': [['press', 1, 'button.h5-study-slot'], ['press', 1, '.h5-study-tile']],
  'StudyHandle.jsx': [['press', 1, '#h5-study-chip']],
  'TaskDrawer.jsx': [['own', 1, 'the device tag, a drag handle: the drag is its feedback']],
  'Terminal.jsx': [['input', 1, 'an invisible file input over an icon button']],
  'UsageTime.jsx': [['press', 1, '.h5-usage-day-row']],
  'chat/ChatRequest.jsx': [['press', 1, '.h5-chat-option']],
  'chat/LineTranslation.jsx': [['content', 1, 'the lines of a translated reply']],
  'chat/chat-rows.jsx': [['press', 1, 'a.h5-chat-filelink'], ['press', 1, '.h5-chat-copy'], ['content', 1, "a reply's text"]],
  'editor-cm.mjs': [['own', 2, "the editor's own panel styles"]],
};

const sources = fs.readdirSync(shell, { recursive: true }).map(String).filter(name => /\.(jsx|mjs|js)$/.test(name)).map(name => name.split(path.sep).join('/'));
const read = name => fs.readFileSync(path.join(shell, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
// `cursor: 'pointer'`, also in a choice (`off ? 'default' : 'pointer'`), in CSS text and on an element's style.
const pointers = source => (source.match(/\bcursor['"]?\s*[:=](?!=)[^,;{}\n]*?\bpointer\b/g) || []).length;
// Uses of PRESS, the import not counted.
const presses = source => (source.replace(/^import .*$/gm, '').match(/\bPRESS\b/g) || []).length;
const sum = (rows, value) => rows.reduce((total, row) => total + value(row), 0);

test('the theme exports the shared pressed tint', async () => {
  const { PRESS, theme } = await import(pathToFileURL(path.join(shell, 'theme.mjs')).href);
  const [[selector, style]] = Object.entries(PRESS);
  assert.ok(selector.startsWith('&:active'), selector);
  assert.match(selector, /:not\(:disabled\)/);
  assert.equal(style.backgroundImage(theme), `linear-gradient(${theme.palette.action.focus}, ${theme.palette.action.focus})`);
});

test('every pointer cursor of the page is in the table', () => {
  const found = Object.fromEntries(sources.map(name => [name, pointers(read(name))]).filter(([, count]) => count));
  const declared = Object.fromEntries(Object.entries(TABLE).map(([name, rows]) => [name, sum(rows, row => row[1])]).filter(([, count]) => count));
  assert.deepEqual(found, declared, 'say in TABLE of this file how a press shows on the new (or gone) control');
});

test('every control declared "press" uses the shared PRESS', () => {
  const want = Object.fromEntries(Object.entries(TABLE).map(([name, rows]) => [name, sum(rows, row => (row[0] === 'press' ? 1 : 0))]).filter(([, count]) => count));
  const have = Object.fromEntries(sources.filter(name => name !== 'theme.mjs').map(name => [name, presses(read(name))]).filter(([, count]) => count));
  assert.deepEqual(have, want);
});

test('the table uses the known words', () => {
  const words = new Set(['press', 'ripple', 'own', 'content', 'input', 'pointer-only']);
  for (const [name, rows] of Object.entries(TABLE)) {
    assert.ok(sources.includes(name), `${name} is gone`);
    for (const [how, , what] of rows) assert.ok(words.has(how) && what, `${name}: ${how}`);
  }
});
