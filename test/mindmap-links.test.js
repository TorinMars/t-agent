// Web links in the text of a topic (scripts/mindmap/links.mjs): the parts of a text and what is shown. The HTML the view draws is tested in test/mindmap-markdown.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = import('../scripts/mindmap/links.mjs');
const links = parts => parts.filter(part => part.link);

test('a markdown link shows its label and keeps the address', async () => {
  const { parseLinks } = await load;
  assert.deepEqual(parseLinks('[\u770b\u677f\u94fe\u63a5](https://www.google.com)'), [{ link: true, label: '\u770b\u677f\u94fe\u63a5', url: 'https://www.google.com', bare: false }]);
});

test('a bare address is a link, with its trailing punctuation left outside', async () => {
  const { parseLinks } = await load;
  const png = 'https://t-agent-1252039904.cos.ap-beijing.myqcloud.com/terminal-images/2026-12-16/a3496e23-beb5-4d72-9cb9-acddf6b819a5.png';
  assert.deepEqual(parseLinks(png), [{ link: true, label: png, url: png, bare: true }]);
  assert.deepEqual(parseLinks('see https://example.com/a?b=1, then'), [{ text: 'see ' }, { link: true, label: 'https://example.com/a?b=1', url: 'https://example.com/a?b=1', bare: true }, { text: ', then' }]);
  assert.equal(links(parseLinks('(https://example.com/x).'))[0].url, 'https://example.com/x');
  assert.equal(links(parseLinks('https://example.com/a_(b)'))[0].url, 'https://example.com/a_(b)', 'balanced brackets belong to the address');
  assert.equal(links(parseLinks('Done! https://example.com/x?! "https://example.com/y"'))[1].url, 'https://example.com/y');
});

test('several links in one text, with the text between kept', async () => {
  const { parseLinks } = await load;
  const parts = parseLinks('A [one](http://a.test/x) and https://b.test/y or [two](https://c.test)');
  assert.deepEqual(parts.map(part => (part.link ? `${part.label}|${part.url}` : part.text)), ['A ', 'one|http://a.test/x', ' and ', 'https://b.test/y|https://b.test/y', ' or ', 'two|https://c.test']);
});

test('a scheme other than http and https stays plain text', async () => {
  const { parseLinks, hasLinks } = await load;
  for (const text of ['[x](javascript:alert(1))', '[x](data:text/html,hi)', '[x](file:///etc/passwd)', 'javascript:alert(1)', 'ftp://example.com/x', '[x](mailto:a@b.test)', '[x](//example.com)', '[x](https://)']) {
    assert.equal(hasLinks(parseLinks(text)), false, text);
    assert.deepEqual(parseLinks(text), [{ text }], text);
  }
  assert.equal(links(parseLinks('[x](javascript:alert(1)) https://ok.test'))[0].url, 'https://ok.test');
});

test('Chinese text around a link', async () => {
  const { parseLinks } = await load;
  assert.deepEqual(parseLinks('\u89c1https://example.com/a\u91cc\u9762\uff0c\u5f88\u597d'), [{ text: '\u89c1' }, { link: true, label: 'https://example.com/a', url: 'https://example.com/a', bare: true }, { text: '\u91cc\u9762\uff0c\u5f88\u597d' }]);
  assert.deepEqual(parseLinks('\u524d[\u6807\u9898](https://example.com)\u540e'), [{ text: '\u524d' }, { link: true, label: '\u6807\u9898', url: 'https://example.com', bare: false }, { text: '\u540e' }]);
});

test('an unclosed or broken markdown link stays text (a bare address inside it still links)', async () => {
  const { parseLinks, hasLinks } = await load;
  for (const text of ['[label](', '[label]', '[label(https://', 'plain text', '', '[a](b c)']) {
    assert.equal(hasLinks(parseLinks(text)), false, text);
    assert.deepEqual(parseLinks(text), [{ text }], text);
  }
  // An empty label is no markdown link, but the address in it is still a bare address.
  assert.deepEqual(parseLinks('[](https://example.com)').map(part => (part.link ? part.url : part.text)), ['[](', 'https://example.com', ')']);
  const parts = parseLinks('[label](https://example.com/x');
  assert.deepEqual(parts.map(part => (part.link ? part.url : part.text)), ['[label](', 'https://example.com/x']);
  assert.equal(links(parseLinks('[label](https://example.com/x y)'))[0].url, 'https://example.com/x');
});

test('the parts always add up to the text that was typed', async () => {
  const { parseLinks } = await load;
  const text = 'x [a](https://a.test) y https://b.test/c. z [broken](';
  const rebuilt = parseLinks(text).map(part => (part.link ? (part.bare ? part.url : `[${part.label}](${part.url})`) : part.text)).join('');
  assert.equal(rebuilt, text);
});

test('what is shown: the label as typed, a long bare address cut to one line', async () => {
  const { parseLinks, linkLabel, BARE_LIMIT } = await load;
  assert.equal(linkLabel(parseLinks('[Board](https://a.test/b)')[0]), 'Board');
  assert.equal(linkLabel(parseLinks('https://a.test/b')[0]), 'a.test/b');
  const long = linkLabel(parseLinks('https://t-agent-1252039904.cos.ap-beijing.myqcloud.com/terminal-images/2026-12-16/a3496e23.png')[0]);
  assert.equal(long.length, BARE_LIMIT);
  assert.ok(long.endsWith('\u2026'));
});

test('a paste of one web link alone is told apart from other text', async () => {
  const { singleWebLink } = await load;
  assert.equal(singleWebLink({ text: '  https://a.test/x?q=1#y\n' }), 'https://a.test/x?q=1#y');
  assert.equal(singleWebLink({ text: 'HTTP://A.TEST', html: '<a href="http://a.test">A</a>' }), 'HTTP://A.TEST');
  for (const text of ['', 'plain words', 'see https://a.test', 'https://a.test now', 'https://a.test\nhttps://b.test', 'mailto:a@b.test', 'ftp://a.test', 'https://', '[a](https://a.test)']) {
    assert.equal(singleWebLink({ text }), '', text);
  }
  assert.equal(singleWebLink({ custom: '{"magic":1}', text: 'https://a.test' }), '', 'copied topics');
});

// What a named link must be: one link with that address, shown by the view as `shown`.
async function named(name, url, shown, address = url) {
  const { parseLinks, MAX_LABEL } = await load;
  const { markdownLink, parseInline, inlineText } = await import('../scripts/mindmap/markdown.mjs');
  const text = markdownLink(name, url);
  const parts = parseLinks(text);
  assert.equal(parts.length, 1, text);
  assert.equal(parts[0].url, address, text);
  assert.equal(parts[0].bare, false, text);
  assert.ok(parts[0].label.length <= MAX_LABEL, text);
  assert.deepEqual(parseInline(text).map(node => [node.type, node.url]), [['link', address]], text);
  assert.equal(inlineText(text), shown, text);
  return text;
}

test('a named link is stored as markdown and shows the name', async () => {
  assert.equal(await named('  Project\n\t board ', 'https://a.test/b', 'Project board'), '[Project board](https://a.test/b)');
  assert.equal(await named('a_b (v2)', 'https://a.test', 'a_b (v2)'), '[a_b (v2)](https://a.test)', 'a name that reads as typed is not escaped');
  await named('\u770b\u677f', 'https://a.test', '\u770b\u677f');
});

test('a name with brackets or markup still makes one link', async () => {
  await named('[draft] plan', 'https://a.test', '(draft) plan');
  for (const name of ['**bold**', '`code`', '*a* ~~b~~ _c_', 'ends with \\', 'a\\*b', 'see https://other.test', '](https://other.test)']) {
    await named(name, 'https://a.test', name.replace(/\[/g, '(').replace(/\]/g, ')'));
  }
});

test('a long name is cut to the label limit and an unbalanced address is encoded', async () => {
  const { MAX_LABEL, validUrl } = await load;
  await named('x'.repeat(MAX_LABEL + 50), 'https://a.test', 'x'.repeat(MAX_LABEL));
  // Escaping makes a label longer: the name is cut further, so that what is stored stays within the limit.
  await named('`a` '.repeat(MAX_LABEL), 'https://a.test', '`a` '.repeat(MAX_LABEL).slice(0, 333).trim());
  await named('a', 'https://a.test/x_(y)', 'a');
  await named('a', 'https://a.test/1)', 'a', 'https://a.test/1%29');
  await named('a', 'https://a.test/((2)', 'a', 'https://a.test/%28(2)');
  assert.ok(validUrl('https://a.test/1%29'));
});

test('an empty name leaves the address alone', async () => {
  const { markdownLink } = await import('../scripts/mindmap/markdown.mjs');
  for (const name of ['', '   \n ', null, undefined]) assert.equal(markdownLink(name, 'https://a.test/x)'), 'https://a.test/x)');
});
