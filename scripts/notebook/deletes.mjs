// Deleting a cell with Undo ("Delete with Undo" in docs/design/shell-notebook-page.md, "Deleting and undo" in docs/design/deleting-and-undo.md). The
// engine cannot put a cell's outputs back, so nothing is sent while Undo is offered: the cell is only hidden, and the `delete` op goes when the
// capsule ends, or at once on flush, on leaving the notebook and when the view is destroyed. Pure (no DOM): test/notebook-ops.test.js.
//
// `offer(count, undo, end)`: shows the capsule for `count` hidden cells; `undo` is its button, `end` is called once when it is gone. It returns a
// function that takes the capsule down, or null when the page has no capsules (the delete is then sent at once).
// `commit(ids)`: sends the deletes. `changed(ids, restored)`: what is hidden changed.
export function createDeferredDeletes({ offer, commit, changed = () => {} }) {
  let group = null; // { ids, dismiss }: the cells the capsule shows offers to bring back
  const sending = new Set(); // committed, still in the notebook here until `commit` has taken them out

  function send() {
    if (!group) return;
    const { ids, dismiss } = group;
    group = null;
    if (dismiss) dismiss();
    for (const id of ids) sending.add(id);
    commit(ids);
    for (const id of ids) sending.delete(id);
  }

  return {
    // Is this cell to be left out of what is shown, run and counted?
    has: id => sending.has(id) || Boolean(group && group.ids.includes(id)),
    // Cells deleted while the capsule shows are one group: Undo brings every one back.
    remove(id) {
      const mine = { ids: group ? [...group.ids, id] : [id], dismiss: null };
      group = mine;
      changed([id], false);
      const undo = () => {
        if (group !== mine) return;
        group = null;
        changed(mine.ids, true);
      };
      mine.dismiss = offer(mine.ids.length, undo, () => { if (group === mine) send(); });
      if (!mine.dismiss && group === mine) send();
    },
    commit: send,
  };
}
