// The dense rows of the app lists (Clipboard, Memories, Prototypes, Mail) with a pointer: one 32px line (ONE_LINE_ROW of the theme), or at most 44px
// where the second line is content the person reads. Every rule here sits under POINTER, so touch input mode keeps what it had. The sizes are the
// theme's (`DENSE_SIZES`, theme.mjs).
import { DENSE_SIZES, ONE_LINE_ROW } from './theme.mjs';

// The opposite of TOUCH (theme.mjs): input mode 'pointer'.
export const POINTER = 'html:not([data-input="touch"]) &';
export const DENSE_ROW = { line: DENSE_SIZES.row, twoLines: DENSE_SIZES.twoLines, tile: ONE_LINE_ROW.tile, button: DENSE_SIZES.button, text: '20px' };
// An icon button of a row, and the icon in it.
export const ROW_BUTTON = { [POINTER]: { width: DENSE_ROW.button, height: DENSE_ROW.button, p: 0, '& svg': { width: DENSE_SIZES.rowIcon, height: DENSE_SIZES.rowIcon } } };
// The metadata at the right end of a row: the caption style, cut with an ellipsis, never more than a third of the row.
export const ROW_META = { [POINTER]: { typography: 'caption', lineHeight: DENSE_ROW.text, flex: '0 1 auto', maxWidth: '35%', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } };
// A small outlined field over such a list: one row high.
export const DENSE_FIELD = {
  [POINTER]: {
    '& .MuiOutlinedInput-root': { height: DENSE_SIZES.field, typography: 'body2' },
    '& .MuiOutlinedInput-input': { height: '100%', boxSizing: 'border-box', py: 0 },
    '& .MuiInputLabel-root': { typography: 'body2' },
    '& .MuiInputLabel-root:not(.MuiInputLabel-shrink)': { transform: 'translate(14px, 6px) scale(1)' },
  },
};
