// The person's own words are never translated ("The person's own words" in docs/design/interface-language.md): I18n.keep holds against exact keys and
// patterns, and no translated sentence of the page's sources quotes a name, a title or a label of the person without it.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('@babel/parser');

const root = path.resolve(__dirname, '..');
const I18n = require('../public/js/i18n.js');
global.I18n = I18n;
for (const name of ['ui', 'server', 'extra']) require(`../public/js/i18n-zh-${name}.js`);

const bare = text => text.replace(/\u2063/g, '');
const WORDS = ['Docs', 'Menu', 'Settings', 'Delete', 'Recent', 'Check the header', 'Release notes', 'Delete 3 files'];

test('a kept value stays as written through exact keys, patterns and a second pass', () => {
  I18n.set('zh');
  for (const word of WORDS) {
    assert.notEqual(I18n.t(word), word, `"${word}" is a sample the dictionaries would translate`);
    assert.equal(bare(I18n.t(I18n.keep(word))), word);
    const sentence = I18n.t(`${I18n.keep(word)} is offline`);
    assert.ok(bare(sentence).includes(word), sentence);
    assert.doesNotMatch(sentence, /offline/, 'the words around it are still translated');
    assert.equal(I18n.t(sentence), sentence, 'the observer\'s second pass changes nothing');
  }
  I18n.set('en');
  assert.equal(I18n.keep('Docs'), 'Docs', 'nothing is added in English');
});

test('the sentences the page shows about a restart are Chinese, with the names and the counts kept', async () => {
  I18n.set('zh');
  const { itemText, itemWords } = await import('../scripts/h5-shell/keep.mjs');
  const restart = { source: 'restart' };
  assert.equal(bare(itemText(restart, 'Service restarted: 3 sessions need you \u00b7 Docs', I18n.t)), '\u670d\u52a1\u5df2\u91cd\u542f\uff1a3 \u4e2a\u4f1a\u8bdd\u9700\u8981\u4f60 \u00b7 Docs');
  assert.notEqual(itemWords(restart, 'All sessions were opened or continued', I18n.t), 'All sessions were opened or continued');
  assert.equal(itemText({ source: 'cli' }, 'Docs', I18n.t), 'Docs', 'anything else is the person\'s words');
  // The restart notice names sessions: each name is kept, the sentence around them is translated.
  const notice = bare(I18n.t(`5 sessions need you: ${I18n.keep('Docs')}, ${I18n.keep('Menu')} and 3 more.`));
  assert.ok(notice.includes('Docs, Menu') && notice.includes('5') && !/need you|more/.test(notice), notice);
  I18n.set('en');
});

// Expressions that are the person's words by their name: `x.title`, `x.name`, `taskTitle`, `sessionName`, `engineName`.
const OWN_PROPERTY = /^(title|name|taskTitle|sessionName|engineName|engine_name|task_title|home_name)$/;
const OWN_NAME = /^(taskTitle|sessionName|engineName|deviceName)$/;
const PRODUCT = /^(entry|app|plugin|item\.app|preset|model|option|kind|group|tab|action|part|field|mode|provider|backend)\b/;

function files(dir) {
  return fs.readdirSync(dir).filter(name => /\.(jsx|mjs|js)$/.test(name)).map(name => path.join(dir, name));
}

test('no translated sentence of the sources quotes a name or a title without keep()', () => {
  const found = [];
  for (const file of [...files(path.join(root, 'scripts', 'h5-shell')), ...files(path.join(root, 'scripts', 'h5-shell', 'chat')), ...files(path.join(root, 'scripts', 'mindmap')), path.join(root, 'public', 'js', 'h5.js')]) {
    const source = fs.readFileSync(file, 'utf8');
    const ast = parse(source, { sourceType: 'unambiguous', plugins: ['jsx'] });
    (function walk(node) {
      if (!node || typeof node.type !== 'string') return;
      if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && /^(t|tr)$/.test(node.callee.name) && node.arguments[0] && node.arguments[0].type === 'TemplateLiteral') {
        for (const expression of node.arguments[0].expressions) {
          const text = source.slice(expression.start, expression.end);
          if (PRODUCT.test(text) || /\bkeep\(/.test(text)) continue;
          const own = (expression.type === 'MemberExpression' && !expression.computed && OWN_PROPERTY.test(expression.property.name))
            || (expression.type === 'Identifier' && OWN_NAME.test(expression.name));
          if (own) found.push(`${path.basename(file)}: ${text}`);
        }
      }
      // A tool's own name (an MCP server's) and a folder, put into a counted sentence (the chat view).
      if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'tfill') {
        for (const argument of node.arguments.slice(1)) {
          const text = source.slice(argument.start, argument.end);
          if (/\b(toolLabel|folderLabel|folderName)\(/.test(text) && !/\bkeep\(/.test(text)) found.push(`${path.basename(file)}: ${text}`);
        }
      }
      for (const [field, child] of Object.entries(node)) {
        if (field === 'loc') continue;
        if (Array.isArray(child)) child.forEach(walk); else if (child && typeof child.type === 'string') walk(child);
      }
    })(ast.program);
  }
  assert.deepEqual(found, [], 'wrap the value in keep() (a product word such as an app\'s title is recognised by PRODUCT)');
});
