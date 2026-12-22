// The edits of the note's text box (scripts/mindmap/note-edit.mjs): the toolbar's wraps and prefixes, list continuation, indenting, the pasted link, the task
// box toggle and the Mermaid source check, and that what the note renderer draws for them runs and loads nothing ("Markdown notes" in docs/design/mind-maps.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Marked } = require(path.join(__dirname, '..', 'public', 'vendor', 'marked', 'marked-15.0.12.min.js'));

const modules = (async () => ({ edit: await import('../scripts/mindmap/note-edit.mjs'), note: await import('../scripts/mindmap/note.mjs') }))();

// A box written as text: `|` is the caret, `[[` and `]]` the ends of a selection.
function box(text) {
  if (text.includes('[[')) {
    const start = text.indexOf('[[');
    const rest = text.slice(0, start) + text.slice(start + 2);
    const end = rest.indexOf(']]');
    return { value: rest.slice(0, end) + rest.slice(end + 2), start, end };
  }
  const at = text.indexOf('|');
  return { value: text.slice(0, at) + text.slice(at + 1), start: at, end: at };
}
function show(state) {
  if (!state) return state;
  const { value, start, end } = state;
  return start === end ? `${value.slice(0, start)}|${value.slice(start)}` : `${value.slice(0, start)}[[${value.slice(start, end)}]]${value.slice(end)}`;
}
const same = (result, expected) => assert.equal(show(result), expected);

test('bold, italic, strikethrough and code wrap the selection and come off again', async () => {
  const { toggleWrap } = (await modules).edit;
  for (const marker of ['**', '*', '~~', '`']) {
    const on = toggleWrap(box('a [[word]] b'), marker);
    same(on, `a ${marker}[[word]]${marker} b`);
    same(toggleWrap(on, marker), 'a [[word]] b');
    same(toggleWrap(box('a | b'), marker), `a ${marker}|${marker} b`);
    same(toggleWrap(box(`a ${marker}|${marker} b`), marker), 'a | b');
  }
  same(toggleWrap(box('[[ spaced ]]'), '**'), ' **[[spaced]]** ');
  same(toggleWrap(box('**[[word]]**'), '*'), '***[[word]]***'); // italic beside bold
  same(toggleWrap(box('***[[word]]***'), '*'), '**[[word]]**');
  same(toggleWrap(box('[[**word**]]'), '**'), '[[word]]');
  same(toggleWrap(box('[[- one\n- two]]'), '**'), '[[- **one**\n- **two**]]');
  same(toggleWrap(box('[[- **one**\n- **two**]]'), '**'), '[[- one\n- two]]');
  same(toggleWrap(box('[[a`b]]'), '`'), '``[[a`b]]``');
  same(toggleWrap(box('\u4e2d\u6587[[\u7c97\u4f53]]\u5b57'), '**'), '\u4e2d\u6587**[[\u7c97\u4f53]]**\u5b57');
});

test('link: wraps with the caret in the address, comes off, and a pasted address makes it', async () => {
  const { toggleLink, pasteLink } = (await modules).edit;
  same(toggleLink(box('see [[this]] now')), 'see [this](|) now');
  same(toggleLink(box('see |')), 'see [|]()');
  same(toggleLink(box('[[https://a.test/x_(y)]]')), '[|](https://a.test/x_%28y%29)');
  same(toggleLink(box('see [th|is](https://a.test) now')), 'see [[this]] now');
  same(pasteLink(box('see [[this]] now'), ' https://a.test/p \n'), 'see [this](https://a.test/p)| now');
  assert.equal(pasteLink(box('see | now'), 'https://a.test'), null);
  assert.equal(pasteLink(box('[[word]]'), 'not an address'), null);
  assert.equal(pasteLink(box('[[word]]'), 'javascript:alert(1)'), null);
  assert.equal(pasteLink(box('[[https://b.test]]'), 'https://a.test'), null);
  assert.equal(pasteLink(box('```\n[[x]]\n```'), 'https://a.test'), null);
});

test('headings, lists, tasks and quotes are set on the whole lines and taken off', async () => {
  const { setHeading, togglePrefix } = (await modules).edit;
  same(setHeading(box('Ti|tle'), 2), '## Ti|tle');
  same(setHeading(box('## Ti|tle'), 3), '### Ti|tle');
  same(setHeading(box('## Ti|tle'), 0), 'Ti|tle');
  same(togglePrefix(box('[[one\ntwo]]'), 'bullet'), '[[- one\n- two]]');
  same(togglePrefix(box('[[- one\n- two]]'), 'bullet'), '[[one\ntwo]]');
  same(togglePrefix(box('[[- one\n- two]]'), 'number'), '[[1. one\n2. two]]');
  same(togglePrefix(box('[[1. one\n2. two]]'), 'task'), '[[- [ ] one\n- [ ] two]]');
  same(togglePrefix(box('  - nes|ted'), 'task'), '  - [ ] nes|ted');
  same(togglePrefix(box('[[a\n\nb]]'), 'quote'), '[[> a\n\n> b]]');
  same(togglePrefix(box('> a|'), 'quote'), 'a|');
  same(togglePrefix(box('|'), 'bullet'), '- |');
});

test('code block, table and rule are blocks of their own', async () => {
  const { toggleCodeBlock, insertTable, insertRule } = (await modules).edit;
  same(toggleCodeBlock(box('|')), '```\n|\n```');
  const made = toggleCodeBlock(box('text\n[[a = 1]]'));
  same(made, 'text\n\n```\n[[a = 1]]\n```');
  same(toggleCodeBlock(made), 'text\n\n[[a = 1]]');
  same(toggleCodeBlock(box('[[```\nx\n```]]')), '[[x]]');
  same(insertTable(box('|')), '| [[Column 1]] | Column 2 |\n| --- | --- |\n|  |  |');
  assert.equal(insertTable(box('above|')).value, 'above\n\n| Column 1 | Column 2 |\n| --- | --- |\n|  |  |');
  same(insertRule(box('above|')), 'above\n\n---\n\n|');
});

test('Enter continues a list or a quote and ends it on an empty item', async () => {
  const { continueLine } = (await modules).edit;
  same(continueLine(box('- one|')), '- one\n- |');
  same(continueLine(box('* a|b')), '* a\n* |b');
  same(continueLine(box('9. nine|')), '9. nine\n10. |');
  same(continueLine(box('- [x] done|')), '- [x] done\n- [ ] |');
  same(continueLine(box('  - deep|')), '  - deep\n  - |');
  same(continueLine(box('> quoted|')), '> quoted\n> |');
  same(continueLine(box('> - q|')), '> - q\n> - |');
  same(continueLine(box('- one\n- |')), '- one\n\n|');
  same(continueLine(box('- [ ] |')), '|');
  same(continueLine(box('> a\n> |')), '> a\n\n|');
  same(continueLine(box('- one\n  - |')), '- one\n- |'); // a nested item goes one level out first
  assert.equal(continueLine(box('plain|')), null);
  assert.equal(continueLine(box('|- before the sign')), null);
  assert.equal(continueLine(box('[[- one]]')), null);
  assert.equal(continueLine(box('```\n- in code|\n```')), null);
});

test('Tab and Shift+Tab indent list items; outside a list Tab is two spaces and Shift+Tab leaves', async () => {
  const { indentLines } = (await modules).edit;
  same(indentLines(box('- one\n- t|wo'), false), '- one\n  - t|wo');
  same(indentLines(box('- one\n  - t|wo'), true), '- one\n- t|wo');
  same(indentLines(box('1. t|wo'), false), '   1. t|wo');
  same(indentLines(box('[[- a\n- b]]'), false), '[[  - a\n  - b]]');
  same(indentLines(box('- t|op'), true), '- t|op');
  same(indentLines(box('wo|rd'), false), 'wo  |rd');
  assert.equal(indentLines(box('wo|rd'), true), null);
});

test('a task box toggle changes exactly one character, counted as drawn', async () => {
  const { edit, note } = await modules;
  const renderer = note.noteRenderer(Marked);
  const states = source => note.taskStates(renderer, source);
  const source = '```\n- [ ] in code\n```\n\n- [ ] one\n  - [x] nested\n    - [ ] deeper\n1. [ ] numbered\n\n> - [ ] quoted\n\n    - [ ] indented code\n\n- [ ]no box\n- not [ ] one';
  assert.deepEqual(states(source), [false, true, false, false, false]);
  for (let i = 0; i < 5; i += 1) {
    const next = edit.toggleTask(source, i, states);
    assert.equal(next.length, source.length);
    const changed = [...next].map((ch, at) => (ch === source[at] ? null : at)).filter(at => at !== null);
    assert.equal(changed.length, 1, `box ${i}`);
    assert.deepEqual(states(next), states(source).map((on, k) => (k === i ? !on : on)));
    assert.equal(edit.toggleTask(next, i, states), source);
  }
  assert.equal(edit.toggleTask(source, 5, states), null);
  // CRLF: the block is read with \n, and the saved note keeps its own line breaks, so only the one character differs.
  const crlf = 'Title\r\n\r\n- [ ] a\r\n- [ ] b\r\n';
  const parts = note.splitNote(renderer, crlf);
  parts.blocks[1].text = edit.toggleTask(parts.blocks[1].text, 1, states);
  assert.equal(note.noteText(parts.blocks, parts.crlf), 'Title\r\n\r\n- [ ] a\r\n- [x] b');
});

test('what is drawn for code, tables, task boxes and diagrams runs and loads nothing', async () => {
  const { note, edit } = await modules;
  const renderer = note.noteRenderer(Marked);
  const html = renderer.parse('```js"><img src=x>\n<script>alert(1)</script>\n```\n\n| <b>a</b> | ![p](https://evil.test/p.png) |\n|:--:|--:|\n| [x](javascript:alert(1)) | <img src=x> |\n\n- [ ] <input type="checkbox" onclick="x()">\n\n```mermaid\ngraph TD; A["<img src=https://evil.test/a.png>"]\n```\n');
  assert.ok(!/<(script|img|b)\b/i.test(html), html);
  assert.ok(!/href="javascript|onclick="/i.test(html), html);
  assert.equal(html.match(/<input /g).length, 1, 'only the box of the task itself is an input');
  assert.match(html, /<th align="center">/);
  assert.equal(edit.mermaidProblem('graph TD\n  A-->B'), null);
  assert.equal(edit.mermaidProblem('sequenceDiagram\n  Alice->>Bob: Hi'), null);
  for (const bad of [
    'graph TD; A["<img src=https://evil.test/a.png>"]', 'flowchart TD\n A@{ img: "https://evil.test/a.png" }', 'graph TD; A["![x](https://evil.test/a.png)"]',
    'graph TD\n A\n style A fill:url(https://evil.test/a)', 'graph TD\n A\n classDef x fill:u\\72l(//evil.test)', '---\nconfig:\n  themeCSS: x\n---\ngraph TD; A', 'graph TD; A["#lt;img src=x#gt;"]',
  ]) assert.ok(edit.mermaidProblem(bad), bad);
  assert.equal(edit.mermaidProblem(`graph TD\n${'A-->B\n'.repeat(2000)}`), 'This diagram is too large to draw');
  const made = edit.mermaidSource('%%{init: {"securityLevel":"loose"}}%%\ngraph TD; A');
  assert.ok(!made.includes('loose') && made.startsWith('%%{init: {"htmlLabels": false') && made.endsWith('graph TD; A'));
  assert.match(edit.mermaidSource('---\ntitle: T\n---\ngraph TD; A'), /^---\ntitle: T\n---\n%%\{init/);
});

test('Enter leaves the block only at the very end, on an empty line', async () => {
  const { leaveBlock } = (await modules).edit;
  assert.equal(leaveBlock(box('a paragraph\n|')), 'a paragraph');
  assert.equal(leaveBlock(box('- one\n\n|')), '- one');
  assert.equal(leaveBlock(box('> said\n\n  |')), '> said');
  assert.equal(leaveBlock(box('```\ncode\n```\n|')), '```\ncode\n```');
  for (const stays of ['a paragraph|', 'two\nlines|', 'a\n|b', 'a\n\n|more', '|', '\n|', '```\ncode\n|', '~~~\n\n|', '[[a]]\n', 'a\n|\n']) assert.equal(leaveBlock(box(stays)), null, JSON.stringify(stays));
});

test('a block started by the person stands apart, and empty it changes no bytes', async () => {
  const { joinNote } = (await modules).note;
  const blocks = [{ head: '', text: '# H', tail: '\n' }, { head: '', text: 'text', tail: '' }];
  const added = { head: '', text: '', tail: '', apart: true };
  assert.equal(joinNote([blocks[0], added, blocks[1]]), '# H\ntext');
  assert.equal(joinNote([blocks[0], { ...added, text: 'new' }, blocks[1]]), '# H\n\nnew\n\ntext');
  assert.equal(joinNote([...blocks, { ...added, text: 'new' }]), '# H\ntext\n\nnew');
});
