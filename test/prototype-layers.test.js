'use strict';
// The layers panel of the prototype editor: the tree of a screen's source and the drop rule (scripts/h5-shell/prototype-layers.mjs), the editor's marks, wrap and
// unwrap (lib/prototype-edit.js) and their use in the draft. See "The layers panel" in docs/design/prototype-editing.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const edit = require('../lib/prototype-edit');
const { srcdocOf } = require('../lib/prototype-doc');

const layers = () => import('../scripts/h5-shell/prototype-layers.mjs');
const model = () => import('../scripts/h5-shell/prototype-edit-model.mjs');

const AWKWARD = `<!doctype html>
<title>Home</title>
<style>.a{}</style>
<body class=page>
  <!-- <div>not an element</div> -->
  <header data-name='Top bar'><h1>A   long heading that goes on and on for quite a while</h1></header>
  <ul id=list>
    <li>One
    <li>Two <b>bold</b>
  </ul>
  <img src=a.png alt="">
  <svg viewBox="0 0 1 1"><path d="M0 0"/></svg>
  <div class="card wide"></div>
  <p>Text<br>more</p>
  <input id="q">
  <a href=#go:x>Link</a>
  <script>document.title = '<div>';</script>
</body>
`;
const eidOf = (source, predicate) => edit.parseSource(source).elements.find(node => node.eid && predicate(node)).eid;
const tagged = (source, tag, index = 0) => edit.parseSource(source).elements.filter(node => node.eid && node.tag === tag)[index].eid;
const shape = node => [node.tag, ...node.children.map(shape)];

test('the tree of a source: comments, left-out end tags, void elements, svg, names and kinds', async () => {
  const { buildTree } = await layers();
  const tree = buildTree(AWKWARD);
  assert.deepEqual(shape(tree.root), ['body', ['header', ['h1']], ['ul', ['li'], ['li', ['b']]], ['img'], ['svg'], ['div'], ['p'], ['input'], ['a']]);
  assert.equal(tree.root.eid, tagged(AWKWARD, 'body'));
  const [header, list, img, svg, card, p, input, a] = tree.root.children;
  assert.equal(header.label, 'Top bar');
  assert.equal(header.name, 'Top bar');
  assert.match(header.children[0].label, /^A long heading that goes on.*…$/);
  assert.ok(header.children[0].label.length <= 32);
  assert.equal(list.label, 'ul#list');
  assert.deepEqual(list.children.map(node => node.label), ['One', 'Two']);
  assert.deepEqual([img.label, svg.label, card.label, p.label, input.label, a.label], ['img', 'svg', 'div.card', 'Text more', 'input#q', 'Link']);
  assert.deepEqual([header.kind, header.children[0].kind, list.kind, img.kind, svg.kind, card.kind, input.kind, a.kind], ['container', 'text', 'container', 'image', 'image', 'container', 'field', 'action']);
  assert.equal(card.holds, true, 'an empty box takes things');
  assert.equal(list.children[0].holds, false, 'an item that only holds text does not');
  // A fragment has no body element: the root row stands for it.
  const fragment = buildTree('<div><p>a</p></div>');
  assert.equal(fragment.root.eid, 0);
  assert.deepEqual(shape(fragment.root), ['body', ['div', ['p']]]);
});

test('a row keeps its path across edits; only open rows are listed, and only those in sight are drawn', async () => {
  const { ancestorPaths, buildTree, rowWindow, treeKey, visibleRows } = await layers();
  const before = buildTree(AWKWARD);
  const link = before.root.children.at(-1);
  const item = before.root.children[1].children[1];
  const after = buildTree(edit.insertElement(AWKWARD, tagged(AWKWARD, 'header'), 'before', '<div>new</div>').html);
  assert.equal(after.byPath.get(link.path).label, 'Link');
  assert.equal(after.byPath.get(item.path).label, 'Two');
  assert.notEqual(after.byPath.get(link.path).eid, link.eid, 'the number changed, the path did not');
  const closed = new Set([before.root.children[1].path]);
  const rows = visibleRows(before, closed);
  assert.ok(!rows.includes(item));
  assert.deepEqual(ancestorPaths(item), [before.root.children[1].path, 'body']);
  const list = before.root.children[1];
  assert.deepEqual(treeKey('ArrowRight', rows, rows.indexOf(list), closed), { toggle: list.path });
  assert.equal(treeKey('ArrowRight', visibleRows(before, new Set()), 3, new Set()).row, list.children[0]);
  assert.equal(treeKey('ArrowLeft', rows, rows.indexOf(list), closed).row, before.root);
  assert.equal(treeKey('End', rows, 0, closed).row, rows.at(-1));
  assert.equal(treeKey('x', rows, 0, closed), null);
  const many = buildTree(`<body>${'<p>x</p>'.repeat(2000)}</body>`);
  assert.equal(visibleRows(many, new Set()).length, 2001);
  const drawn = rowWindow(2001, 3200, 640, 1999);
  assert.ok(drawn.length < 50 && drawn.includes(100) && drawn.includes(1999), String(drawn.length));
});

test('the drop rule of the tree', async () => {
  const { buildTree, canDrop, dropPosition } = await layers();
  const source = '<body><div id="box"><p>a</p></div><p id="text">t</p><img><section data-locked><div id="in"><p>b</p></div></section></body>';
  const tree = buildTree(source);
  const [box, text, img, locked] = tree.root.children;
  const inside = locked.children[0];
  assert.equal(canDrop(text, box, 'inside'), true);
  assert.equal(canDrop(text, box, 'before'), true);
  assert.equal(canDrop(box, box, 'after'), false, 'not beside itself');
  assert.equal(canDrop(box, box.children[0], 'after'), false, 'not into what it holds');
  assert.equal(canDrop(box, text, 'inside'), false, 'a text takes nothing');
  assert.equal(canDrop(box, img, 'inside'), false, 'a void element takes nothing');
  assert.equal(canDrop(text, locked, 'inside'), false);
  assert.equal(canDrop(text, locked, 'before'), true, 'beside a locked element is outside it');
  assert.equal(canDrop(text, inside, 'inside'), false);
  assert.equal(canDrop(text, inside, 'after'), false);
  assert.equal(canDrop(inside, box, 'inside'), true, 'the tree takes an element out of a locked one');
  assert.equal(canDrop(text, tree.root, 'before'), false);
  assert.equal(canDrop(text, tree.root, 'inside'), true);
  assert.equal(canDrop(tree.root, box, 'inside'), false);
  assert.deepEqual([dropPosition(box, 0.1), dropPosition(box, 0.5), dropPosition(box, 0.9), dropPosition(text, 0.4), dropPosition(text, 0.6), dropPosition(tree.root, 0)], ['before', 'inside', 'after', 'before', 'after', 'inside']);
});

test('the three marks are written and removed, and no other byte changes', () => {
  const source = '<body>\n  <!-- c -->\n  <div  class=card>x</div>\n  <img src=a/>\n  <a href=x/>y</a>\n  <br/><input disabled />\n</body>';
  const card = tagged(source, 'div');
  const named = edit.setMark(source, card, 'data-name', '  The "main" <card> &\n more ').html;
  assert.equal(named, source.replace('<div  class=card>', '<div  class=card data-name="The &quot;main&quot; &lt;card> &amp; more">'));
  assert.equal(edit.setMark(named, card, 'data-name', 'Other').html, source.replace('<div  class=card>', '<div  class=card data-name="Other">'));
  assert.equal(edit.setMark(named, card, 'data-name', '').html, source);
  assert.equal(edit.setMark(source, card, 'data-name', 'x'.repeat(200)).html.match(/x+"/)[0].length, 81);
  for (const tag of ['div', 'img', 'a', 'input']) {
    const eid = tagged(source, tag);
    for (const name of ['hidden', 'data-locked']) {
      const on = edit.setMark(source, eid, name, true).html;
      assert.notEqual(on, source);
      assert.equal(edit.setMark(on, eid, name, true).html, on);
      assert.equal(edit.setMark(on, eid, name, false).html.replace(/ \/>/g, ' />'), source, `${tag} ${name}`);
    }
  }
  assert.ok(edit.setMark(source, tagged(source, 'a'), 'hidden', true).html.includes('<a href=x/ hidden>'), 'an unquoted value that ends in "/" stays whole');
  assert.equal(edit.setMark('<p hidden class=a hidden="">x</p>', 1, 'hidden', false).html, '<p class=a>x</p>');
  assert.equal(edit.setMark(source, card, 'onclick', 'x').html, source, 'no other attribute');
  assert.equal(edit.setMark(source, tagged(source, 'body'), 'hidden', true).html, source, 'not the screen itself');
});

test('wrap: siblings on their own lines, apart, inline and left open', () => {
  const source = '<body>\n  <h1>A</h1>\n  <!-- keep -->\n  <p>B</p>\n  <footer>C</footer>\n</body>';
  const two = edit.wrapElements(source, [tagged(source, 'h1'), tagged(source, 'p')]);
  assert.equal(two.html, '<body>\n  <div data-name="Group">\n    <h1>A</h1>\n  <!-- keep -->\n  <p>B</p>\n  </div>\n  <footer>C</footer>\n</body>');
  assert.equal(two.eid, eidOf(two.html, node => node.tag === 'div'));
  const apart = edit.wrapElements(source, [tagged(source, 'footer'), tagged(source, 'h1')], { name: 'Stack', style: 'display: flex' });
  assert.equal(apart.html, '<body>\n  <div data-name="Stack" style="display: flex">\n    <h1>A</h1>\n    <footer>C</footer>\n  </div>\n  <!-- keep -->\n  <p>B</p>\n</body>');
  const inline = '<div><b>a</b> and <i>c</i></div>';
  assert.equal(edit.wrapElements(inline, [tagged(inline, 'b')]).html, '<div><div data-name="Group"><b>a</b></div> and <i>c</i></div>');
  const open = '<ul><li>One<li>Two<li>Three</ul>';
  const wrapped = edit.wrapElements(open, [tagged(open, 'li', 1)]).html;
  assert.equal(wrapped, '<ul><li>One</li><div data-name="Group"><li>Two</li></div><li>Three</ul>');
  const nothing = (html, eids) => assert.equal(edit.wrapElements(html, eids).html, html);
  nothing(source, [tagged(source, 'body')]);
  nothing(source, []);
  nothing('<div><p>a</p></div><p>b</p>', [1 + 1, 3]); // not siblings
  nothing('<table><tr><td>a</td></tr></table>', [2]);
  nothing('<p><span>a</span></p>', [2]); // a <div> would end the paragraph
  assert.equal(edit.canWrap(open, [tagged(open, 'li')]), true);
});

test('unwrap: a container without text of its own is replaced by its children', () => {
  const source = '<body>\n  <div class="g">\n    <h1>A</h1>\n    <!-- keep -->\n    <p>B</p>\n  </div>\n  <p>C</p>\n</body>';
  const result = edit.unwrapElement(source, tagged(source, 'div'));
  assert.equal(result.html, '<body>\n    <h1>A</h1>\n    <!-- keep -->\n    <p>B</p>\n  <p>C</p>\n</body>');
  assert.equal(result.eid, tagged(result.html, 'h1'));
  const open = '<body><ul><li>x<div><p>a<p>b</div>tail</ul></body>';
  const inner = edit.unwrapElement(open, tagged(open, 'div'));
  assert.deepEqual(edit.parseSource(inner.html).elements.map(node => [node.tag, node.parent.tag]), [['body', '#root'], ['ul', 'body'], ['li', 'ul'], ['p', 'li'], ['p', 'li']]);
  assert.ok(inner.html.includes('<p>b</p>tail'), inner.html);
  for (const [html, tag] of [['<div>text<b>a</b></div>', 'div'], ['<div></div>', 'div'], ['<div>x</div>', 'div'], ['<button><b>a</b></button>', 'button']]) {
    assert.equal(edit.unwrapElement(html, tagged(html, tag)).html, html);
    assert.equal(edit.canUnwrap(html, tagged(html, tag)), false);
  }
});

test('a change of the panel is one undo step, and marks keep the selection', async () => {
  const { applyLayer, startDraft, htmlOf, stepHistory, allBeside } = await model();
  const source = '<body><h1>A</h1><p>B</p><div data-locked><b>c</b></div></body>';
  const draft = startDraft({ version: 1, screens: [{ id: 'home', name: 'Home', html: source }], css: '' });
  const [h1, p] = [tagged(source, 'h1'), tagged(source, 'p')];
  const hidden = applyLayer(draft, 'home', [p], { op: 'hide', eids: [h1, p], on: true });
  assert.equal(htmlOf(hidden.draft, 'home'), source.replace('<h1>', '<h1 hidden>').replace('<p>', '<p hidden>'));
  assert.deepEqual(hidden.eids, [p]);
  assert.equal(hidden.draft.past.length, 1);
  const stacked = applyLayer(draft, 'home', [h1, p], { op: 'stack', eids: [h1, p] });
  assert.ok(htmlOf(stacked.draft, 'home').includes('<div data-name="Stack" style="display: flex; flex-direction: column; gap: 8px"><h1>A</h1><p>B</p></div>'));
  assert.equal(stacked.eids.length, 1);
  assert.deepEqual(stepHistory(stacked.draft, 'undo', 'home', stacked.eids[0], stacked.eids).eids, [h1, p], 'undo gives the selection back');
  const dropped = applyLayer(draft, 'home', [h1, p], { op: 'drop', eids: [h1, p], target: tagged(source, 'b'), position: 'after' });
  assert.ok(htmlOf(dropped.draft, 'home').includes('<b>c</b><h1>A</h1><p>B</p></div>'), htmlOf(dropped.draft, 'home'));
  assert.equal(applyLayer(draft, 'home', [h1], { op: 'ungroup', eids: [h1] }).changed, false);
  // Select all leaves locked elements out.
  assert.deepEqual(allBeside(source, 0), [h1, p]);
  assert.deepEqual(allBeside(source, tagged(source, 'b')), []);
});

test('the hidden attribute hides in view and edit mode, whatever the css of the prototype says', () => {
  for (const options of [{ html: '<p hidden>x</p>', css: 'p{display:flex}' }, { html: '<p hidden>x</p>', edit: true }]) {
    assert.ok(srcdocOf(options).includes('<style>@layer tagent-base{[hidden]{display:none!important}}</style>'));
  }
});
