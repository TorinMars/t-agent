// Lays out the commit graph. Commits come newest first, a parent after its children (git log --date-order). Each row gets the column and colour
// of its commit and the line pieces of the upper half (from the row above to the middle) and the lower half (from the middle to the row below).
'use strict';

const COLORS = 8;

function createGraphLayout() {
  let lanes = []; // { hash, color } | null: what each column waits for
  let nextColor = 0;
  let width = 0;

  const freeLane = () => {
    const at = lanes.indexOf(null);
    return at === -1 ? lanes.length : at;
  };

  function add(commit) {
    let column = lanes.findIndex(lane => lane && lane.hash === commit.hash);
    const tip = column === -1;
    if (tip) {
      column = freeLane();
      lanes[column] = { hash: commit.hash, color: nextColor++ % COLORS };
    }
    const color = lanes[column].color;
    const top = [];
    lanes.forEach((lane, i) => {
      if (!lane || (tip && i === column)) return;
      top.push({ from: i, to: lane.hash === commit.hash ? column : i, color: lane.color });
    });
    // Every column that waited for this commit ends here.
    lanes = lanes.map(lane => (lane && lane.hash === commit.hash ? null : lane));
    const passing = lanes.map((lane, i) => (lane ? i : -1)).filter(i => i !== -1);
    const bottom = passing.map(i => ({ from: i, to: i, color: lanes[i].color }));
    commit.parents.forEach((parent, index) => {
      let target = index === 0 ? -1 : lanes.findIndex(lane => lane && lane.hash === parent);
      if (target === -1) {
        target = index === 0 && !lanes[column] ? column : freeLane();
        lanes[target] = { hash: parent, color: index === 0 ? color : nextColor++ % COLORS };
      }
      bottom.push({ from: column, to: target, color: index === 0 ? color : lanes[target].color });
    });
    while (lanes.length && !lanes[lanes.length - 1]) lanes.pop();
    const used = Math.max(column + 1, ...top.map(l => Math.max(l.from, l.to) + 1), ...bottom.map(l => Math.max(l.from, l.to) + 1));
    width = Math.max(width, used);
    return { column, color, top, bottom };
  }

  return { add, width: () => width };
}

module.exports = { createGraphLayout, COLORS };
