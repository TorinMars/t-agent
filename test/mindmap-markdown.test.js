// Inline markdown in the text of a topic (scripts/mindmap/markdown.mjs): the tree of a text, what is shown and the HTML the view draws. Display only: the text is never changed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');

const load = import('../scripts/mindmap/markdown.mjs');

// A short form of a tree: "text", strong(...), em(...), del(...), code:x, link:url(...).
const show = tree => tree.map(node => {
  if (node.type === 'text') return JSON.stringify(node.text);
  if (node.type === 'code') return `code:${JSON.stringify(node.text)}`;
  if (node.type === 'link') return `link:${node.url}(${show(node.children)})`;
  return `${node.type}(${show(node.children)})`;
}).join(' ');
const shape = async text => show((await load).parseInline(text));
const plain = async text => assert.equal(await shape(text), JSON.stringify(text), `stays plain: ${text}`);

test('bold, italic, strikethrough and code', async () => {
  assert.equal(await shape('**bold**'), 'strong("bold")');
  assert.equal(await shape('__bold__'), 'strong("bold")');
  assert.equal(await shape('*italic*'), 'em("italic")');
  assert.equal(await shape('_italic_'), 'em("italic")');
  assert.equal(await shape('~~gone~~'), 'del("gone")');
  assert.equal(await shape('`code`'), 'code:"code"');
  assert.equal(await shape('a **b** c _d_ e'), '"a " strong("b") " c " em("d") " e"');
  assert.equal(await shape('***both***'), 'em(strong("both"))');
});

test('nesting: bold with italic, italic with bold, strikethrough with bold, a link inside bold, bold inside a link', async () => {
  assert.equal(await shape('**a _b_ c**'), 'strong("a " em("b") " c")');
  assert.equal(await shape('*a **b** c*'), 'em("a " strong("b") " c")');
  assert.equal(await shape('~~a **b** c~~'), 'del("a " strong("b") " c")');
  assert.equal(await shape('**[Board](https://a.test/x)**'), 'strong(link:https://a.test/x("Board"))');
  assert.equal(await shape('**see https://a.test/x**'), 'strong("see " link:https://a.test/x("a.test/x"))', 'the closing markers are not part of a bare address');
  assert.equal(await shape('[**Board**](https://a.test/x)'), 'link:https://a.test/x(strong("Board"))');
});

test('a backslash shows the marker as typed', async () => {
  assert.equal(await shape('\\*not italic\\*'), '"*not italic*"');
  assert.equal(await shape('\\**a*'), '"*" em("a")');
  assert.equal(await shape('\\_a\\_ \\`b\\` \\~~c\\~~ \\[d\\]'), '"_a_ `b` ~~c~~ [d]"');
  assert.equal(await shape('a\\\\b'), '"a\\\\b"', 'two backslashes show one');
  await plain('C:\\dir\\file'); // a backslash before an ordinary letter is kept
});

test('a marker inside a word stays plain', async () => {
  for (const text of ['snake_case_name', 'my_dir/file_name.txt', '2 * 3 * 4', '2*3*4', 'a*b*c', 'x_ y _z', 'a * b', '* a *', '5 ~ 6 ~ 7']) await plain(text);
  assert.equal(await shape('_private_name'), '"_private_name"');
  assert.equal(await shape('__init__.py'), 'strong("init") ".py"', 'a double underscore pair is bold, as in CommonMark');
  assert.equal(await shape('use _this_ one'), '"use " em("this") " one"');
  assert.equal(await shape('(_x_)'), '"(" em("x") ")"');
});

test('a marker with no partner stays plain', async () => {
  for (const text of ['**open', 'close**', '*', '**', '`tick', '~~half', '~one~', '____', '****', 'a ** b ** c', 'a `` b']) await plain(text);
  assert.equal(await shape('**bold* x'), '"*" em("bold") " x"');
});

test('code is literal and holds markers, links and escapes as typed', async () => {
  assert.equal(await shape('`**no** _no_ \\* [a](https://a.test)`'), 'code:"**no** _no_ \\\\* [a](https://a.test)"');
  assert.equal(await shape('x `a` y `b` z'), '"x " code:"a" " y " code:"b" " z"');
  assert.equal(await shape('`` a`b ``'), 'code:"a`b"');
  assert.equal(await shape('**`x`**'), 'strong(code:"x")');
  assert.equal(await shape('`a`b`'), 'code:"a" "b`"');
});

test('Chinese text around markers', async () => {
  assert.equal(await shape('\u4e2d**\u6587**\u5b57'), '"\u4e2d" strong("\u6587") "\u5b57"');
  assert.equal(await shape('\u4e2d*\u6587*\u5b57'), '"\u4e2d" em("\u6587") "\u5b57"');
  assert.equal(await shape('**\u91cd\u70b9**\uff0c\u7ee7\u7eed'), 'strong("\u91cd\u70b9") "\uff0c\u7ee7\u7eed"');
  assert.equal(await shape('\u3002**\u201c\u5f15\u7528\u201d**\u3002'), '"\u3002" strong("\u201c\u5f15\u7528\u201d") "\u3002"');
  assert.equal(await shape('~~\u5220\u9664~~\u7ebf'), 'del("\u5220\u9664") "\u7ebf"');
  assert.equal(await shape('[\u770b\u677f](https://a.test/x)\u540e'), 'link:https://a.test/x("\u770b\u677f") "\u540e"');
  await plain('\u4e2d_\u6587_\u5b57');
});

test('links: markdown and bare addresses, and no other scheme', async () => {
  const { parseInline } = await load;
  assert.equal(await shape('[Board](https://a.test/x)'), 'link:https://a.test/x("Board")');
  assert.equal(await shape('see https://a.test/a_b_c, ok'), '"see " link:https://a.test/a_b_c("a.test/a_b_c") ", ok"', 'markers inside an address are part of it');
  assert.equal(parseInline('[Board](https://a.test/x)')[0].label, 'Board');
  assert.equal(parseInline('https://a.test/x')[0].bare, true);
  for (const text of ['[x](javascript:alert(1))', '[x](data:text/html,hi)', '[x](file:///etc/passwd)', 'javascript:alert(1)', '[x](https://)']) await plain(text);
  assert.equal(await shape('**[x](javascript:alert(1))**'), 'strong("[x](javascript:alert(1))")');
  assert.equal(await shape('[x](javascript:alert(1)) https://ok.test'), '"[x](javascript:alert(1)) " link:https://ok.test("ok.test")');
});

test('HTML-looking text and block markdown stay literal text', async () => {
  for (const text of ['<b>x</b>', '<img src=x onerror=alert(1)>', '# Heading', '- item', '1. item', '> quote', '| a | b |', '```js', 'a & b "c"']) {
    const tree = (await load).parseInline(text);
    assert.ok(tree.every(node => node.type === 'text'), text);
    assert.equal(tree.map(node => node.text).join(''), text);
  }
  assert.equal(await shape('![pic](https://a.test/p.png)'), '"![pic](" link:https://a.test/p.png("a.test/p.png") ")"', 'a picture is not drawn; its address is still a link');
  assert.equal(await shape('**<b>x</b>**'), 'strong("<b>x</b>")');
  assert.equal(await shape('line one\n**line two**'), '"line one\\n" strong("line two")', 'a line break stays in the text');
});

test('the parts add up: the text shown is the typed text without its markers', async () => {
  const { inlineText } = await load;
  assert.equal(inlineText('a **b** _c_ ~~d~~ `e` [f](https://a.test)'), 'a b c d e f');
  assert.equal(inlineText('snake_case \\* **x**'), 'snake_case * x');
  assert.equal(inlineText(''), '');
  assert.equal(inlineText('plain'), 'plain');
});

test('a long text of unpaired markers is read in good time', async () => {
  const { parseInline } = await load;
  const start = Date.now();
  parseInline('*a '.repeat(6000));
  parseInline('*a _b '.repeat(3000));
  parseInline('**a '.repeat(5000) + '**');
  assert.ok(Date.now() - start < 3000, `took ${Date.now() - start} ms`);
});

test('the HTML of a topic: elements from the markers, everything else escaped', async () => {
  const { topicHtml } = await load;
  const { document } = parseHTML('<html><body></body></html>');
  assert.equal(topicHtml('a <b> & "c"', document), 'a &lt;b&gt; &amp; &quot;c&quot;', 'text without markup is escaped as before');
  assert.equal(topicHtml('\\*a\\* & b', document), '*a* &amp; b', 'an escape alone is plain text');
  const holder = document.createElement('div');
  holder.innerHTML = topicHtml('<img src=x onerror=alert(1)> **b <i>x</i>** _i_ ~~s~~ `<c>&` [<b>l</b>](https://example.com/a"b?c=1&d=2) \u4e2d\u6587 [bad](javascript:alert(1))', document);
  assert.equal(holder.querySelectorAll('img, i, script, b').length, 0, 'no element comes from the text');
  assert.equal(holder.querySelector('strong').textContent, 'b <i>x</i>');
  assert.equal(holder.querySelector('em').textContent, 'i');
  assert.equal(holder.querySelector('del').textContent, 's');
  assert.equal(holder.querySelector('code.mm-code').textContent, '<c>&');
  const anchors = [...holder.querySelectorAll('a')];
  assert.equal(anchors.length, 1, 'only the valid link is an anchor');
  assert.equal(anchors[0].getAttribute('href'), 'https://example.com/a"b?c=1&d=2');
  assert.equal(anchors[0].getAttribute('target'), '_blank');
  assert.equal(anchors[0].getAttribute('rel'), 'noopener noreferrer');
  assert.equal(anchors[0].className, 'mm-link');
  assert.equal(anchors[0].textContent, '<b>l</b>', 'the label is text');
  assert.ok(holder.textContent.includes('<img src=x onerror=alert(1)>') && holder.textContent.includes('\u4e2d\u6587') && holder.textContent.includes('[bad](javascript:alert(1))'));
  const nested = document.createElement('div');
  nested.innerHTML = topicHtml('**[Board](https://a.test/x)**', document);
  assert.equal(nested.querySelector('strong > a.mm-link').textContent, 'Board');
});
