// The Done group of a mind map (docs/design/mind-maps.md, "The Done group"): the role on a topic (scripts/mindmap/doc.mjs), who may be marked as done
// and where the move goes (scripts/mindmap/done-group.mjs), and the save guard of services/mindmap.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMindmapService } = require('../services/mindmap');

const docModule = import('../scripts/mindmap/doc.mjs');
const doneModule = import('../scripts/mindmap/done-group.mjs');
const menuModule = import('../scripts/mindmap/topic-menu.mjs');

const topic = (id, extra = {}, children = []) => ({ id, topic: id, ...extra, children });
const done = { role: 'done' };
const sample = () => topic('root', {}, [
  topic('pending', {}, [topic('a', {}, [topic('a1')]), topic('b'), topic('c')]),
  topic('finished', done, [topic('old', {}, [topic('older')])]),
  topic('around', {}, [topic('inner')]),
]);

test('the role is kept on the first topic in tree order only, never on the root', async () => {
  const { sanitizeDoc, plainDoc, withoutTaskLinks } = await docModule;
  const clean = sanitizeDoc({ nodeData: topic('root', done, [topic('a', {}, [topic('a1', done)]), topic('b', done), topic('c', { role: 'other' })]) }).nodeData;
  assert.equal('role' in clean, false, 'the root');
  assert.equal(clean.children[0].children[0].role, 'done');
  assert.equal('role' in clean.children[1], false, 'the second one');
  assert.equal('role' in clean.children[2], false, 'another value');
  assert.equal(plainDoc(sanitizeDoc({ nodeData: sample() })).nodeData.children[1].role, 'done', 'stored');
  assert.equal(withoutTaskLinks(topic('a', done)).role, 'done', 'a copy of a whole map keeps its group');
});

test('a copied or exported branch is not the Done group', async () => {
  const { withoutDoneRole } = await docModule;
  const { subtreeDoc } = await menuModule;
  assert.equal(JSON.stringify(withoutDoneRole(topic('p', done, [topic('c', done)]))).includes('role'), false);
  assert.equal(JSON.stringify(subtreeDoc(sample())).includes('role'), false);
});

test('which topics can be marked as done or made the group', async () => {
  const { doneMenu, findDoneGroup } = await doneModule;
  const root = sample();
  assert.equal(findDoneGroup(root).id, 'finished');
  assert.deepEqual(doneMenu(root, 'root'), { isGroup: false, canBeGroup: false, mark: 'hidden' });
  assert.deepEqual(doneMenu(root, 'a'), { isGroup: false, canBeGroup: true, mark: 'move' });
  assert.deepEqual(doneMenu(root, 'finished'), { isGroup: true, canBeGroup: true, mark: 'hidden' });
  assert.equal(doneMenu(root, 'older').mark, 'hidden', 'inside the group');
  const nested = topic('root', {}, [topic('p', {}, [topic('q', done)])]);
  assert.equal(doneMenu(nested, 'p').mark, 'hidden', 'the group is under it');
  assert.equal(doneMenu(topic('root', {}, [topic('a')]), 'a').mark, 'disabled');
  assert.equal(doneMenu(root, 'gone').mark, 'hidden');
});

test('a move goes to the end of the group; the selection takes the place it left', async () => {
  const { moveTopic, selectionAfter, pathTo } = await doneModule;
  const root = sample();
  assert.equal(selectionAfter(root, 'a'), 'b', 'the next sibling');
  assert.equal(selectionAfter(root, 'c'), 'b', 'else the previous one');
  assert.equal(selectionAfter(root, 'inner'), 'around', 'else the parent');
  assert.equal(moveTopic(root, 'a', 'finished'), true);
  assert.deepEqual(pathTo(root, 'finished').at(-1).children.map(node => node.id), ['old', 'a']);
  assert.equal(pathTo(root, 'a').at(-1).children[0].id, 'a1', 'with everything under it');
  assert.equal(moveTopic(root, 'a', 'pending', 0), true);
  assert.deepEqual(root.children[0].children.map(node => node.id), ['a', 'b', 'c'], 'back to its place');
  assert.equal(moveTopic(root, 'a', 'a1'), false, 'not into its own branch');
  assert.equal(moveTopic(root, 'root', 'a'), false);
});

test('the save guard keeps the role for a client without the feature', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-done-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const service = createMindmapService({ dataDir, log: () => {} });
  const made = await service.create({ title: 'm', data: { nodeData: topic('root', {}, [topic('a', done)]) } });
  let revision = 1;
  const save = async features => {
    await service.update(made.id, { revision, data: { nodeData: topic('root', {}, [topic('a')]) }, ...(features ? { features } : {}) });
    revision += 1;
    return (await service.get(made.id)).data.nodeData.children[0];
  };
  assert.equal((await save(['task', 'session'])).role, 'done', 'an older editor');
  assert.equal((await save(['task', 'session', 'done'])).role, undefined, 'removed on purpose');
});
