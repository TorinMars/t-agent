// Every control the page's sources give a name of its own to record (an id, data-track, data-action, data-key or a class on a button) has a readable
// name in Settings › Usage recording, with its Chinese ("Names of the controls" in docs/design/usage-data.md).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('@babel/parser');

const root = path.resolve(__dirname, '..');
const shell = path.join(root, 'scripts', 'h5-shell');
const I18n = require('../public/js/i18n.js');
global.I18n = I18n;
for (const name of ['ui', 'server', 'extra']) require(`../public/js/i18n-zh-${name}.js`);
I18n.set('zh');

const PRESSED = /^(CopyButton|Button|IconButton|ListItemButton|MenuItem|Tab|ToggleButton|Fab|BottomNavigationAction|Switch|Checkbox|Radio|CardActionArea|ButtonBase|button|SwitchRow|Chip|AccordionSummary|Link)$/;
// Product names and key names that read the same in Chinese.
const SAME = new Set(['HTML', 'CSS', 'VS Code', 'Ctrl+C', 'Ctrl', 'Alt', 'Shift', 'Esc', 'T-Attention', 'iPhone app', 'T-Agent', 'OK', 'Mail', 'VPN']);

function values(node) {
  if (!node) return [];
  if (node.type === 'StringLiteral') return [node.value];
  if (node.type === 'JSXExpressionContainer') return values(node.expression);
  if (node.type === 'ConditionalExpression') return [...values(node.consequent), ...values(node.alternate)];
  if (node.type === 'TemplateLiteral') return [node.quasis.map(quasi => quasi.value.raw).join('sample')];
  return [];
}

function recorded() {
  const keys = new Map();
  const sources = dir => fs.readdirSync(path.join(shell, dir)).filter(name => /\.(jsx|mjs)$/.test(name)).map(name => path.join(dir, name));
  for (const file of [...sources(''), ...sources('chat')]) {
    const ast = parse(fs.readFileSync(path.join(shell, file), 'utf8'), { sourceType: 'module', plugins: ['jsx'] });
    (function walk(node) {
      if (!node || typeof node.type !== 'string') return;
      if (node.type === 'JSXOpeningElement') {
        const name = node.name.name || '';
        const attributes = {};
        for (const attribute of node.attributes) if (attribute.type === 'JSXAttribute') attributes[attribute.name.name] = attribute.value;
        const found = [];
        for (const attribute of ['data-track', 'id', 'inputId', 'data-action']) {
          if (attribute === 'id' && !PRESSED.test(name)) continue;
          for (const value of values(attributes[attribute])) found.push(attribute === 'data-action' ? `action:${value}` : value);
        }
        if (!found.length && PRESSED.test(name)) {
          const own = values(attributes.className).join(' ').split(/\s+/).find(part => /^h5-[a-z0-9-]+$/.test(part));
          if (own) found.push(own);
        }
        // An id built from a value (`h5-settings-tab-${id}`) is named by a family or the suffix rule, checked below.
        for (const key of found) if (key && !key.includes(' ') && !key.includes('sample')) keys.set(key, `${file}:${node.loc.start.line}`);
      }
      for (const [field, child] of Object.entries(node)) {
        if (field === 'loc') continue;
        if (Array.isArray(child)) child.forEach(walk); else if (child && typeof child.type === 'string') walk(child);
      }
    })(ast.program);
  }
  // Controls of the chat view that the walk cannot see: a button by its role (a spread), a button drawn as Markdown's HTML, names built from a
  // value, and the answers of a question (the recorder names them by the row around the radio button or checkbox).
  for (const key of ['h5-chat-bubble', 'h5-chat-copy', 'h5-chat-pop-rewind', 'h5-chat-pop-fork', 'h5-chat-pop-copy', 'h5-chat-pop-translate', 'h5-chat-pop-help', 'h5-chat-pop-check', 'h5-chat-option', 'h5-chat-effort', 'h5-chat-more']) keys.set(key, 'chat');
  return keys;
}

test('every recorded control of the sources has a name, in English and Chinese', async () => {
  const { partsOf, controlName, words } = await import('../scripts/h5-shell/usage-names.mjs');
  const { REGISTRY } = await import('../scripts/h5-shell/apps-registry.mjs');
  const apps = Object.fromEntries(REGISTRY.map(app => [app.id, app.title]));
  const keys = recorded();
  for (const app of REGISTRY) { keys.set(`h5-nav-${app.id}`, 'registry'); keys.set(`h5-bnav-${app.id}`, 'registry'); } // `h5-bnav-*`: recorded by pages that had a bottom bar; the stored data keeps its names
  assert.ok(keys.size > 600, `found ${keys.size} controls`);
  const unnamed = [];
  const untranslated = new Set();
  for (const [key, where] of keys) {
    const parts = partsOf(key, apps);
    if (!parts) { unnamed.push(`${key} (${where})`); continue; }
    for (const part of parts) if (part && !SAME.has(part) && I18n.t(part) === part) untranslated.add(part);
    assert.doesNotMatch(controlName(key, text => text, apps), /h5-|[{}]|undefined/, key);
  }
  for (const part of words()) if (!SAME.has(part) && I18n.t(part) === part) untranslated.add(part);
  assert.deepEqual(unnamed, [], 'add a name to scripts/h5-shell/usage-names.mjs');
  assert.deepEqual([...untranslated], [], 'add the Chinese to public/js/i18n-zh-ui.js');
});

// A repeated key in an object literal is legal and the later entry wins without a word, so the file is read as text: the object cannot show it.
test('the tables of names have no key twice', () => {
  const source = fs.readFileSync(path.join(shell, 'usage-names.mjs'), 'utf8');
  const twice = [];
  (function walk(node) {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'ObjectExpression') {
      const seen = new Set();
      for (const property of node.properties) {
        if (!property.key) continue;
        const key = property.key.value ?? property.key.name;
        if (seen.has(key)) twice.push(`${key} (line ${property.loc.start.line})`);
        seen.add(key);
      }
    }
    for (const [field, child] of Object.entries(node)) {
      if (field === 'loc') continue;
      if (Array.isArray(child)) child.forEach(walk); else if (child && typeof child.type === 'string') walk(child);
    }
  })(parse(source, { sourceType: 'module' }).program);
  assert.deepEqual(twice, [], 'give each key of scripts/h5-shell/usage-names.mjs one entry');
});

test('unknown keys fall back to a tidy form, and the rows of objects are one', async () => {
  const { controlName, groupKey, tidy } = await import('../scripts/h5-shell/usage-names.mjs');
  const plain = text => text;
  assert.equal(tidy('h5-some-new-thing'), 'Some new thing');
  assert.equal(controlName('h5-some-new-thing', plain), 'Some new thing');
  assert.equal(groupKey('h5-proto-row-pr-c4zebaqn37'), 'h5-proto-row-*');
  assert.equal(controlName('h5-proto-row-pr-c4zebaqn37', plain), 'Prototypes: Open a prototype');
  assert.equal(controlName('h5-cal-views/button', plain), 'Calendar views: Button');
  assert.equal(controlName('h5-settings-tab-3', plain), 'Settings: Tab');
  assert.equal(controlName('h5-oss-agent-clear', plain), 'Oss agent: Clear');
  assert.equal(controlName('h5-attention-fab', plain), 'T-Attention: Add a task');
  for (const key of ['h5-attention-view/button', 'h5-title-switch', 'h5-nav-learn', 'action:confirm']) assert.doesNotMatch(controlName(key, plain, { learn: 'Learn' }), /h5-|action:/, key);
});
