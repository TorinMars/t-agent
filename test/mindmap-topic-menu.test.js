// The pure parts of the topic menu: the path of a topic, and the document of one branch ("Topic menu" in docs/design/mind-maps.md).
const test = require('node:test');
const assert = require('node:assert/strict');

const modules = (async () => ({
  menu: await import('../scripts/mindmap/topic-menu.mjs'),
  formats: await import('../scripts/mindmap/formats.mjs'),
  xmind: await import('../scripts/mindmap/xmind.mjs'),
}))();

// Topic data the way the library has it: every child knows its parent.
function withParents(node, parent = null) {
  const copy = { ...node, parent, children: [] };
  copy.children = (node.children || []).map(child => withParents(child, copy));
  return copy;
}
const tree = () => withParents({
  id: 'r', topic: 'Root', children: [
    { id: 'a', topic: 'Chapter 1', children: [{ id: 'a1', topic: 'Section 1.1', children: [{ id: 'a1x', topic: 'Deep **point**', children: [] }] }, { id: 'a2', topic: 'Section 1.2', children: [] }] },
    { id: 'b', topic: 'Chapter 2', children: [] },
  ],
});

test('topicPath joins the topics from the root with a slash', async () => {
  const { menu } = await modules;
  const root = tree();
  assert.equal(menu.topicPath(root), 'Root');
  assert.equal(menu.topicPath(root.children[0]), 'Root/Chapter 1');
  assert.equal(menu.topicPath(root.children[0].children[0]), 'Root/Chapter 1/Section 1.1');
});

test('topicPath uses the text as shown: no markdown marks, one line', async () => {
  const { menu } = await modules;
  const root = tree();
  assert.equal(menu.topicPath(root.children[0].children[0].children[0]), 'Root/Chapter 1/Section 1.1/Deep point');
  const lines = withParents({ id: 'r', topic: 'Top\nline', children: [{ id: 'c', topic: 'a  \r\n  b', children: [] }] });
  assert.equal(menu.topicPath(lines.children[0]), 'Top line/a b');
  assert.equal(menu.topicLabel(null), '');
  assert.equal(menu.topicLabel('[label](https://example.com)'), 'label');
});

test('subtreeDoc makes a map of one branch, with the topic as its root', async () => {
  const { menu, formats, xmind } = await modules;
  const branch = { id: 'a', topic: 'Chapter 1', expanded: false, direction: 1, children: [{ id: 'a1', topic: 'Section 1.1', note: 'n', children: [] }, { id: 'a2', topic: 'Section 1.2', direction: 0, children: [] }] };
  const doc = menu.subtreeDoc(branch);
  assert.equal(doc.nodeData.topic, 'Chapter 1');
  assert.equal(doc.nodeData.expanded, undefined, 'the folding of the branch is not kept on the new root');
  assert.equal(JSON.stringify(doc).includes('direction":0'), false, 'no stale side');
  assert.deepEqual(doc.nodeData.children.map(child => child.topic), ['Section 1.1', 'Section 1.2']);
  assert.deepEqual(doc.arrows, []);
  assert.deepEqual(doc.summaries, []);
  assert.equal(branch.expanded, false, 'the source is not changed');
  // The formats of Export take it as a whole map.
  assert.equal(formats.toOutlineText([doc.nodeData]), 'Chapter 1\n\tSection 1.1\n\tSection 1.2');
  assert.match(formats.toMarkdown([doc.nodeData]), /^# Chapter 1\n/);
  assert.match(formats.toOpml({ title: 'Chapter 1', data: doc }), /<outline text="Chapter 1"/);
  const { doc: parsed } = xmind.parseXmind(xmind.buildXmind({ title: 'Chapter 1', data: doc }));
  assert.equal(parsed.nodeData.topic, 'Chapter 1');
  assert.equal(parsed.nodeData.children.length, 2);
});
