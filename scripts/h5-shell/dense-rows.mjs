// The dense rows of the app lists (Clipboard, Memories, Prototypes, Mail) with a pointer: one 32px line (ONE_LINE_ROW of the theme), or at most 44px
// where the second line is content the person reads. Every rule here sits under POINTER, so touch input mode keeps what it had. To be folded into
// theme.mjs (it was kept apart while the theme was being changed elsewhere).
import { ONE_LINE_ROW } from './theme.mjs';

// The opposite of TOUCH (theme.mjs): input mode 'pointer'.
export const POINTER = 'html:not([data-input="touch"]) &';
export const DENSE_ROW = { line: ONE_LINE_ROW.height, twoLines: 44, tile: ONE_LINE_ROW.tile, button: 28, text: '20px' };
// An icon button of a row, and the icon in it.
export const ROW_BUTTON = { [POINTER]: { width: DENSE_ROW.button, height: DENSE_ROW.button, p: 0, '& svg': { width: 18, height: 18 } } };
// The metadata at the right end of a row: the caption style, cut with an ellipsis, never more than a third of the row.
export const ROW_META = { [POINTER]: { typography: 'caption', lineHeight: DENSE_ROW.text, flex: '0 1 auto', maxWidth: '35%', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } };
// A small outlined field over such a list: 32px high.
export const DENSE_FIELD = {
  [POINTER]: {
    '& .MuiOutlinedInput-root': { height: DENSE_ROW.line, typography: 'body2' },
    '& .MuiOutlinedInput-input': { height: '100%', boxSizing: 'border-box', py: 0 },
    '& .MuiInputLabel-root': { typography: 'body2' },
    '& .MuiInputLabel-root:not(.MuiInputLabel-shrink)': { transform: 'translate(14px, 6px) scale(1)' },
  },
};
