import { DENSE_SIZES } from './theme.mjs';

// The sizes of the dense rows of T-Attention and the Needs you sheet with a pointer ("Dense rows with a pointer" in docs/design/page-attention.md).
// The row and the button are the theme's (`DENSE_SIZES`, theme.mjs); the title lines and the indent are T-Attention's own.
export const DENSE = Object.freeze({
  row: DENSE_SIZES.row, // a one-line row, a search result and a group heading
  line: 28, // the title line of a one-line row
  tight: 24, // the title line above a second line
  button: DENSE_SIZES.button, // every button of a row
  indent: 18, // the middle of the circle from the left edge (the guide line of sub-tasks)
});

export const DENSE_BUTTON_SX = { minWidth: 0, minHeight: DENSE.button, height: DENSE.button, px: 0.75, py: 0, flex: '0 0 auto', whiteSpace: 'nowrap' };
