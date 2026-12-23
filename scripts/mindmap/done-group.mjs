// The pure parts of the Done group of a map (a topic with `role: 'done'`): which topics may be marked as done and where a move goes.
// "The Done group" in docs/design/mind-maps.md. The functions read plain topic data (`children`), and the library's topic data works too.

// The topics from `root` down to the topic `id` (the root first), or null when the map has no such topic.
export function pathTo(root, id, above = []) {
  if (root.id === id) return [...above, root];
  for (const child of root.children || []) {
    const found = pathTo(child, id, [...above, root]);
    if (found) return found;
  }
  return null;
}

// The Done group: the first topic in tree order with the role (never the root), or null.
export function findDoneGroup(root) {
  const stack = [...(root.children || [])].reverse();
  while (stack.length) {
    const node = stack.pop();
    if (node.role === 'done') return node;
    stack.push(...[...(node.children || [])].reverse());
  }
  return null;
}

// What the topic menu offers for the topic `id`:
// `isGroup`: it is the Done group; `canBeGroup`: it may be made the group (every topic but the root);
// `mark`: 'move' (Mark as done), 'disabled' (no Done group yet) or 'hidden' (the root, the group, a topic inside it, or a topic with the group under it).
export function doneMenu(root, id) {
  const path = pathTo(root, id);
  if (!path || path.length < 2) return { isGroup: false, canBeGroup: false, mark: 'hidden' };
  const topic = path[path.length - 1];
  const group = findDoneGroup(root);
  const isGroup = Boolean(group && group.id === id);
  let mark = 'move';
  if (!group) mark = 'disabled';
  else if (path.some(node => node.id === group.id) || pathTo(topic, group.id)) mark = 'hidden';
  return { isGroup, canBeGroup: true, mark };
}

// The topic that takes the place of `id` when it leaves: its next sibling, else its previous one, else its parent.
export function selectionAfter(root, id) {
  const path = pathTo(root, id);
  if (!path || path.length < 2) return null;
  const parent = path[path.length - 2];
  const at = parent.children.findIndex(child => child.id === id);
  return (parent.children[at + 1] || parent.children[at - 1] || parent).id;
}

// Moves the topic `id` (with everything under it) to be the child number `index` of `parentId`, the last one without an index. Changes `root` in
// place and returns whether it did: a topic never goes into its own branch, and the root never moves.
export function moveTopic(root, id, parentId, index) {
  const path = pathTo(root, id);
  if (!path || path.length < 2) return false;
  const topic = path[path.length - 1];
  const target = pathTo(root, parentId);
  if (!target || pathTo(topic, parentId)) return false;
  const from = path[path.length - 2];
  from.children.splice(from.children.findIndex(child => child.id === id), 1);
  const to = target[target.length - 1];
  if (!to.children) to.children = [];
  to.children.splice(index === undefined ? to.children.length : Math.min(index, to.children.length), 0, topic);
  return true;
}
