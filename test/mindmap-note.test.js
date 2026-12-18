// The Markdown note of a topic: the limit, the tooltip excerpt, the safe renderer and the block split that the block editor is built on
// ("Markdown notes" in docs/design/mind-maps.md). The renderer is the page's vendor copy of marked, the same file the page loads.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Marked } = require(path.join(__dirname, '..', 'public', 'vendor', 'marked', 'marked-15.0.12.min.js'));

const modules = (async () => ({ note: await import('../scripts/mindmap/note.mjs'), doc: await import('../scripts/mindmap/doc.mjs') }))();
const renderer = async () => (await modules).note.noteRenderer(Marked);

const FENCE = '```js\nconst a = 1;\n\n\nconst b = 2;\n```';
const SAMPLES = {
  mixed: `\n\n# Title\n\nPara one\nline two\n\n- a\n- b\n  - c\n\n${FENCE}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> quote\n\n---\n[x]: https://example.com/x\n\n<div>html</div>\n\n- [x] done\n- [ ] todo\n\ntrailing\n\n\n`,
  crlf: 'Title\r\n\r\n- a\r\n- b\r\n\r\ntext\r\n',
  tabs: '    indented\n\ttab\n',
  oneLine: 'just text',
  list: '- a\n- b\n',
  empty: '',
  blank: '  \n \n',
  lead: '\n\n\nafter blank lines',
  chinese: '# 标题\n\n段落 中文 **粗**\n\n- 一\n- 二',
};

test('the note limit is its own number, and a long Markdown note survives the document rules', async () => {
  const { doc } = await modules;
  assert.equal(doc.LIMITS.note, 20000);
  const long = `# Heading\n\n${'word '.repeat(3800)}`;
  assert.ok(long.length > 15000 && long.length < 20000);
  const clean = doc.sanitizeDoc({ nodeData: { id: 'r', topic: 'Root', note: long, children: [] } });
  assert.equal(clean.nodeData.note, long);
  const clipped = doc.sanitizeDoc({ nodeData: { id: 'r', topic: 'Root', note: 'x'.repeat(25000), children: [] } });
  assert.equal(clipped.nodeData.note.length, 20000);
});

test('the tooltip excerpt is plain text: marks taken off, cut at 200 characters', async () => {
  const { note } = await modules;
  assert.equal(note.noteExcerpt(''), '');
  assert.equal(note.noteExcerpt(undefined), '');
  assert.equal(note.noteExcerpt('plain old note'), 'plain old note');
  assert.equal(note.noteExcerpt('# Title\n\n**bold** and [a link](https://example.com/x)\n- [x] done\n- [ ] todo\n> quoted'), 'Title\nbold and a link\n☑ done\n☐ todo\nquoted');
  assert.equal(note.noteExcerpt('```js\ncode\n```'), 'code');
  const cut = note.noteExcerpt('word '.repeat(100));
  assert.ok(cut.endsWith('…') && [...cut].length >= 200 && [...cut].length <= 201, `cut: ${cut.length}`);
  assert.equal(note.noteExcerpt('x'.repeat(200)), 'x'.repeat(200));
  const huge = note.noteExcerpt(`${'a'.repeat(19000)}\n\n# end`);
  assert.equal([...huge].length, 201);
  assert.ok(huge.endsWith('\u2026'));
});

test('splitting a note into blocks and joining them again gives the same text, for every shape of note', async () => {
  const { note } = await modules;
  const r = await renderer();
  for (const [name, source] of Object.entries(SAMPLES)) {
    const { blocks, crlf } = note.splitNote(r, source);
    assert.ok(blocks.length >= 1, `${name}: at least one block`);
    assert.equal(note.joinNote(blocks), source.replace(/\r\n/g, '\n'), `${name}: joined`);
    assert.equal(crlf, name === 'crlf', `${name}: crlf`);
  }
  const { blocks } = note.splitNote(r, SAMPLES.mixed);
  assert.deepEqual(blocks.map(block => (block.token ? block.token.type : 'source')), ['heading', 'paragraph', 'list', 'code', 'table', 'blockquote', 'hr', 'source', 'html', 'list', 'paragraph']);
  assert.equal(blocks[3].text, FENCE, 'a fenced code is one block, blank lines inside it included');
  assert.equal(blocks[2].text, '- a\n- b\n  - c', 'a list with a nested list is one block');
  // Without the library the note is one block of text.
  const plain = note.splitNote(null, SAMPLES.mixed);
  assert.equal(plain.blocks.length, 1);
  assert.equal(note.joinNote(plain.blocks), SAMPLES.mixed);
});

test('a note that was not edited is saved as it was; an edited one keeps its line breaks and loses only blank edges', async () => {
  const { note } = await modules;
  const r = await renderer();
  const { blocks, crlf } = note.splitNote(r, SAMPLES.crlf);
  assert.equal(note.noteText(blocks, crlf), 'Title\r\n\r\n- a\r\n- b\r\n\r\ntext');
  const lf = note.splitNote(r, 'one\n\ntwo\n\n');
  lf.blocks[1].text = 'two changed';
  assert.equal(note.noteText(lf.blocks, lf.crlf), 'one\n\ntwo changed');
  // An empty block is left out, and a block that was the last one is separated from the new last one.
  lf.blocks.push({ head: '', text: '', tail: '', token: null });
  assert.equal(note.joinNote(lf.blocks), 'one\n\ntwo changed\n\n');
  lf.blocks[2].text = 'three';
  assert.equal(note.noteText(lf.blocks, false), 'one\n\ntwo changed\n\nthree');
  // Blank lines typed into a block make two blocks when the text is read again.
  const typed = note.splitNote(r, 'first\n\nsecond');
  assert.equal(typed.blocks.length, 2);
  // A mixed line-break note is read as \n.
  assert.equal(note.eolOf('a\r\nb\nc').crlf, false);
  assert.equal(note.eolOf('a\rb').text, 'a\nb');
});

test('a block is drawn as Markdown, a link definition and a note without the library as source', async () => {
  const { note } = await modules;
  const r = await renderer();
  const html = source => note.renderBlock(r, note.splitNote(r, source).blocks[0]);
  assert.match(html('# Title').html, /<h1>Title<\/h1>/);
  assert.match(html('- a\n- b').html, /<ul>[\s\S]*<li>a<\/li>[\s\S]*<li>b<\/li>/);
  assert.match(html('- [x] done\n- [ ] todo').html, /<input[^>]*type="checkbox"/);
  assert.match(html('**bold** and *it*').html, /<strong>bold<\/strong> and <em>it<\/em>/);
  assert.match(html('| a | b |\n|---|---|\n| 1 | 2 |').html, /<table>/);
  assert.match(html(FENCE).html, /<pre><code class="language-js">/);
  assert.equal(html('[x]: https://example.com/x').source, true);
  assert.equal(note.renderBlock(null, note.splitNote(null, 'text').blocks[0]).source, true);
  assert.equal(note.renderBlock(r, note.splitNote(r, '').blocks[0]).html, '');
  // The old plain notes keep their line breaks.
  assert.match(html('line one\nline two').html, /line one<br>line two/);
});

test('the preview never runs or loads anything: raw HTML and pictures are text, only web and mail links are live', async () => {
  const r = await renderer();
  const out = source => r.parse(source);
  const script = out('<script>alert(1)</script>\n\nok');
  assert.ok(!/<script/i.test(script) && script.includes('&lt;script&gt;'), script);
  const img = out('<img src=https://evil.test/x.png onerror=alert(1)>');
  assert.ok(!/<img/i.test(img), img);
  const inline = out('text <img src="https://evil.test/x.png"> and <b onclick="x()">bold</b>');
  assert.ok(!/<img|<b /i.test(inline), inline);
  const md = out('![alt text](https://evil.test/pic.png)');
  assert.ok(!/<img|src=/i.test(md) && md.includes('alt text'), md);
  const data = out('![x](data:image/png;base64,AAAA)');
  assert.ok(!/<img/i.test(data), data);
  const bad = out('[click](javascript:alert(1)) [data](data:text/html,x) [file](file:///etc/passwd) [rel](/relative)');
  assert.ok(!/<a /i.test(bad) && !/href=/i.test(bad), bad);
  const entity = out('[x](&#106;avascript:alert(1)) [y](jav&#x09;ascript:alert(1))');
  assert.ok(!/href="javascript/i.test(entity) && !/<a [^>]*href="[^"]*javascript:/i.test(entity), entity);
  const good = out('[web](https://example.com/a?b=1&c=2) [mail](mailto:a@example.com) <https://auto.example.com>');
  assert.equal((good.match(/<a /g) || []).length, 3, good);
  assert.ok((good.match(/rel="noopener noreferrer"/g) || []).length === 3 && (good.match(/target="_blank"/g) || []).length === 3, good);
  assert.ok(good.includes('b=1&amp;c=2'), good);
  // A quote in a title cannot leave the attribute.
  const title = out('[t](https://example.com/ "a\\" onmouseover=\\"x")');
  assert.match(title, /^<p><a href="[^"]*" title="[^"]*" target="_blank" rel="noopener noreferrer">t<\/a><\/p>/, title);
});
