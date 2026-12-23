import { ONE_LINE_ROW } from './theme.mjs';

// The sizes of the dense rows of T-Attention and the Needs you sheet with a pointer ("Dense rows with a pointer" in docs/design/page-attention.md).
// T-Attention's own for now; fold them into the theme beside ONE_LINE_ROW.
export const DENSE = Object.freeze({
  row: ONE_LINE_ROW.height, // a one-line row, a search result and a group heading
  line: 28, // the title line of a one-line row
  tight: 24, // the title line above a second line
  button: 28, // every button of a row
  indent: 18, // the middle of the circle from the left edge (the guide line of sub-tasks)
});

export const DENSE_BUTTON_SX = { minWidth: 0, minHeight: DENSE.button, height: DENSE.button, px: 0.75, py: 0, flex: '0 0 auto', whiteSpace: 'nowrap' };
