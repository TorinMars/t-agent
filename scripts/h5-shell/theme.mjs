import { createElement, forwardRef } from 'react';
import { alpha, createTheme, keyframes } from '@mui/material/styles';
import { blue, grey, pink } from '@mui/material/colors';
import Fade from '@mui/material/Fade';
import Slide from '@mui/material/Slide';
import { DURATION, EASING, PAGE_SCALE, SOFT_FADE, play, useReducedMotion } from './motion.mjs';

// On a touch screen (input mode 'touch', `<html data-input="touch">`, set by entry.jsx before the first render) every button, list row, checkbox and
// text input is at least 44 x 44px, the size of a fingertip (Apple HIG 44pt, WCAG 2.5.5). A computer (input mode 'pointer') keeps the compact sizes.
// The rule is in the theme, so a new button gets it too; a component that needs a smaller look keeps a 44px target with padding or a `::after`.
export const TOUCH = 'html[data-input="touch"] &';
// The one-line rows of the task list and of the Recent list (TaskDrawer.jsx, RecentRow.jsx): their height with a pointer and in touch input mode,
// and the kind tile at their start ("Task list look" in docs/design/page-task-list.md).
export const ONE_LINE_ROW = { height: 32, touchHeight: 44, tile: 20 };
// The task mark of a Recent row (RecentRow.jsx): its diameter, the size of its two characters and of a lone CJK character or emoji, and the dark ink on
// the mark's light colour (the 200 shades of task-order.mjs; test/h5-task-mark.test.js checks the contrast).
export const TASK_MARK = Object.freeze({ size: ONE_LINE_ROW.tile, fontSize: 10, wideFontSize: 12, fontWeight: 700, ink: '#121212' });
// The compact layout of a computer (wide layout with a pointer; `isCompact`), the owner's choice from prototypes pr-uabvx7wc98 and pr-ocy2nvb72j,
// 2026-12-23 ("The compact layout" in docs/design/page-navigation.md): the session header and its buttons, the rail with icons only and its items,
// the search field of the list, and the band behind a task row (the dark theme's 1dp surface, opaque because the row is sticky).
export const COMPACT = { header: 40, button: 32, railItem: 40, field: 32, band: '#1e1e1e', bandHover: '#2a2a2a' };
export const isCompact = state => Boolean(state.wide) && state.input === 'pointer';

// The sizes of the dense layout of a computer's pointer (the owner's decision, 2026-12-24; "The dense theme" in docs/design/page-dialogs.md), in one
// place, also read as `theme.dense`. `row` / `twoLines`: a list row of one line and of two; `menuItem`, `menuPad`: a line of a menu and the space above
// and below its list; `titleRow`: the panel's title row; `dialogRow`: a dialog's title row and actions row; `field`: a small field or button over a
// list; `settingsField`: a field of the dense Settings; `icon`, `rowIcon`: the icon of a menu or popup row and of a row's button; `button`: an icon
// button or small button of a row.
export const DENSE_SIZES = Object.freeze({
  row: ONE_LINE_ROW.height, twoLines: 44, menuItem: 30, menuPad: 4, titleRow: 40, dialogRow: 44, field: 32, settingsField: 40, icon: 20, rowIcon: 18, button: 28,
});
// Theme styles of the pointer input mode. Menus: these win over a menu item's plain `sx`, so every menu of the page is dense; an item sets a finger
// size under TOUCH.
const POINTER_STYLE = 'html[data-input="pointer"] &';
// Dialogs, inside one that is not full screen (a full-screen form keeps its sizes; a bottom sheet is no dialog). `:where` adds no specificity: a
// dialog's own `sx` on that row's box (no padding, a title beside its close button) still wins; the rules for what is inside it (the action buttons,
// the close button and h6 of a title) win over that part's plain `sx`. The `*` keeps emotion from reading a selector that starts with `:` as a
// pseudo-class of the element itself.
export const DENSE_DIALOG = '*:where(html[data-input="pointer"] .MuiDialog-paper:not(.MuiDialog-paperFullScreen)) &';
// The sides of a row of its own inside a dialog, level with the title and the content: 24px, 16px with a pointer.
export const DIALOG_SIDE = { px: 3, [DENSE_DIALOG]: { px: 2 } };
// Caption text beside a body2 name on one line: half a pixel lower, so the two sit on one baseline.
export const ON_ROW_CAPTION = { position: 'relative', top: '0.5px' };
// The part of a row that is cut first: `slot` takes what the others leave, `text` is cut with an ellipsis, and is not drawn at all when the slot is
// too narrow to say anything (a lone clipped letter).
export const CUT_FIRST = {
  slot: { flex: '1 1 0', minWidth: 0, containerType: 'inline-size' },
  text: { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', '@container (max-width: 32px)': { display: 'none' } },
};
const FINGER = { [TOUCH]: { minWidth: 44, minHeight: 44 } };
// The touch target rule for icon buttons that stand side by side in one row (the owner's decision, 2026-12-27): from 32px wide, their 44px height
// kept, next to each other with no gap and no overlap. About 14 to 16px lie between two of their icons, so the box follows the icon: 16px icons in
// 32px boxes, 22px icons in 36px boxes. For the `sx` of the row that holds them: `sx={[own, SIDE_BY_SIDE]}`.
const sideBySide = (width, others = null) => ({ [TOUCH]: { gap: 0, '& > .MuiIconButton-root': { width, minWidth: width }, ...others } });
export const SIDE_BY_SIDE = sideBySide(32);
// The right group of a phone's session header (22px icons). Its two buttons that are not icon buttons follow: Plan usage, 40px for its bars and
// percentage, and Links, which grows with a long count.
export const SIDE_BY_SIDE_HEADER = sideBySide(36, { '& > #h5-usage': { width: 40, minWidth: 40 }, '& > #h5-header-links': { minWidth: 36, paddingLeft: 0, paddingRight: 0, gap: '2px' } });
// A control that keeps a smaller look gets a 44px tall hit area centred on it: a `::after` that the browser counts as part of the control for a tap.
// Measured on the page by scripts/test-h5-phone-targets-browser.cjs ("Phone touch targets" in docs/design/page-bundles-and-tests.md).
export const HIT_44 = { position: 'relative', '&::after': { content: '""', position: 'absolute', left: 0, right: 0, top: 'calc(50% - 22px)', bottom: 'calc(50% - 22px)' } };

// The pressed state of a hand-made control and of a link: one that is not built on MUI's ButtonBase (no ripple) and has no pressed state of its own
// ("The browser's tap highlight" in docs/design/page-shell.md). While it is held, MD2's pressed overlay lies over what it shows, as a background
// image, so its own background colour stays under it. A disabled button, and a row whose input is disabled, does not tint. Spread it into the
// control's style; it is a plain object (the colour is the variable `--h5-press`, set on `:root` by MuiCssBaseline below), so it works in `sx`, in
// a theme override and in `styled()`. Content that also takes a tap never gets it. test/press-state.test.js holds the table of the controls.
export const PRESS = { '&:active:not(:disabled):not(:has(:disabled))': { backgroundImage: 'linear-gradient(var(--h5-press), var(--h5-press))' } };

// Settings as rows (SettingRows.jsx; "Settings rows" in docs/design/settings-rows.md): the numbers of a row, in one place, read as `theme.settings`.
// `row` / `twoLines`: the smallest height of a row of one line and of two, with a pointer on a computer (`pointer`) and otherwise (`touch`).
export const SETTINGS_ROWS = Object.freeze({
  pointer: { row: 36, twoLines: 44, control: 28, padY: 3 }, touch: { row: 48, twoLines: 48, control: 44, padY: 8 },
  padLeft: 16, padRight: 12, gap: 12, selectWidth: 224, radioRow: 56, dot: 7, savedMs: 1500, headingLine: 28, nameShare: '38%', savedPhoneFont: '0.625rem',
  // The form a row opens: fields side by side from `twoColumns` px of form width (pointer), the gaps between its fields and parts, its bottom padding.
  form: { twoColumns: 600, columnGap: 12, rowGap: 12, gap: 12, padBottom: 12 },
  // "When to tell me" of T-Attention's page: the width of a choice in a cell, of its saved mark's column, and of a number field of a row.
  table: { select: 108, saved: 56, number: 80 },
});

// The Material UI dark theme, with the buttons and inputs made flat and compact: sentence case, no shadow, one corner radius. The colours are as they come,
// plus `notice`: a filled blue for a request that waits for the user on top of the dark terminal (the copy bar, Terminal.jsx). It is the primary
// hue (MUI blue) at 800: the dark theme's own blues (primary #90caf9, info #29b6f6) are too light for white text, while white on blue 800 is 5.7:1
// (WCAG AA). `button` / `buttonHover` are the white filled button on it, whose blue text keeps at least 5:1 at rest and on hover; `ring` is the
// primary blue of the one highlight pulse when the bar appears.
// `calendar`: the colour of each kind of event of the T-Attention calendar (AttentionCalendar.jsx; "Calendar view" in
// docs/design/page-attention-calendar.md), at the 200/300 shades MD2 uses on a dark surface: once the primary blue, repeats teal, birthdays pink,
// anniversaries orange (dots, chip tints; the chip text is the same hue lightened). The dark theme's own info blue is too close to the primary. MUI's
// colour values, written out (teal, pink and orange would each bring their whole palette into the first screen).
const palette = {
  mode: 'dark', notice: { main: blue[800], contrastText: '#fff', button: '#fff', buttonHover: blue[50], ring: blue[200] },
  calendar: { once: blue[200], repeat: '#80cbc4', birthday: '#f48fb1', anniversary: '#ffb74d' },
};
const base = createTheme({ palette });

// `<Typography color="text.secondary">` (or "warning.main", "primary.light"): Material UI 9 no longer reads a palette path in Typography's `color`
// prop (only names such as 'textSecondary' and 'warning'), so every hint and caption written that way came out in the full white of the headings.
// These variants give the paths their colour again.
const TEXT_COLORS = [
  ...['primary', 'secondary', 'disabled'].map(key => ({ props: { color: `text.${key}` }, style: { color: base.palette.text[key] } })),
  ...['primary', 'secondary', 'error', 'warning', 'info', 'success'].flatMap(hue => ['main', 'light', 'dark'].map(shade => ({ props: { color: `${hue}.${shade}` }, style: { color: base.palette[hue][shade] } }))),
];

// Dialogs (the dialogs part of the single-view redesign; "One dialog pattern" in docs/design/page-dialogs.md). Every MUI Dialog of the page:
// the title in h6 (MUI's default) with 24px at the sides, the content in body1 / body2 with 24px at the sides, the actions at the bottom right 8px apart
// (MUI's defaults), an 8px corner radius (a theming choice, like the buttons; MD2's default is 4px), and on a phone (under 600px) 16px margins instead of
// 32px, so a centred dialog keeps most of the width. A full-screen dialog keeps no margin and no radius. The kinds and the order of the buttons are set
// where each dialog is drawn: text buttons, the dismissive one first, a contained primary one only to create or save, a destructive one in the error colour.
// With a pointer (DENSE_DIALOG) a centred dialog is dense: a 44px title row with a 16px title, 16px at the sides, 14px text and a 44px actions row with
// small buttons. Touch input mode and a full-screen form keep the sizes above.
const PHONE = '@media (max-width: 599.95px)';
const PHONE_WIDTH = { [PHONE]: { maxWidth: 'calc(100% - 32px)' } };
export const DIALOG_RADIUS = 8;
const DIALOGS = {
  MuiDialog: {
    styleOverrides: {
      paper: { borderRadius: DIALOG_RADIUS, [PHONE]: { margin: 16 } },
      paperScrollPaper: { [PHONE]: { maxHeight: 'calc(100% - 32px)' } },
      paperWidthXs: PHONE_WIDTH,
      paperWidthSm: PHONE_WIDTH,
      paperWidthMd: PHONE_WIDTH,
      paperFullWidth: { [PHONE]: { width: 'calc(100% - 32px)' } },
      paperFullScreen: { margin: 0, width: '100%', maxWidth: '100%', maxHeight: 'none', borderRadius: 0, [PHONE]: { margin: 0, width: '100%', maxWidth: '100%', maxHeight: 'none' } },
    },
  },
  // The close button at the end of a title (`edge="end"`, -12px) reached 4px past a title with `pr: 1` and the paper cut that part off its target:
  // -8px keeps the whole 44px inside the paper.
  MuiDialogTitle: {
    styleOverrides: {
      root: {
        overflowWrap: 'anywhere', '& > .MuiIconButton-edgeEnd': { marginRight: -8 },
        [DENSE_DIALOG]: {
          boxSizing: 'border-box', minHeight: DENSE_SIZES.dialogRow, paddingTop: 10, paddingBottom: 10, paddingLeft: 16, paddingRight: 16, fontSize: '1rem', lineHeight: '24px',
          '& .MuiTypography-h6': { fontSize: '1rem', lineHeight: '24px' },
          // A close button in the title row stays 32px and does not make the row taller.
          '& > .MuiIconButton-root': { padding: 4, marginTop: -4, marginBottom: -4 },
        },
      },
    },
  },
  MuiDialogContent: { styleOverrides: { root: { [DENSE_DIALOG]: { paddingLeft: 16, paddingRight: 16, fontSize: '0.875rem', '& .MuiTypography-body1': { fontSize: '0.875rem' } } } } },
  MuiDialogContentText: { styleOverrides: { root: { overflowWrap: 'anywhere', [DENSE_DIALOG]: { fontSize: '0.875rem', lineHeight: 1.43 } } } },
  MuiDialogActions: {
    styleOverrides: {
      root: {
        [DENSE_DIALOG]: {
          boxSizing: 'border-box', minHeight: DENSE_SIZES.dialogRow, paddingTop: 8, paddingBottom: 8,
          '& .MuiButton-root': { minHeight: DENSE_SIZES.button, paddingTop: 4, paddingBottom: 4, fontSize: '0.8125rem', lineHeight: '20px' },
          '& .MuiButton-outlined': { paddingTop: 3, paddingBottom: 3 },
        },
      },
    },
  },
};

// Menus (every MUI Menu and MenuItem): with a pointer an item is one line of 30px with 14px text and a 20px icon (a second line makes it taller), the
// list has 4px above and below, and a divider 4px. Touch input mode keeps MUI's sizes.
const MENU_DIVIDER = { marginTop: DENSE_SIZES.menuPad, marginBottom: DENSE_SIZES.menuPad };
const MENU_TEXT = { fontSize: '0.875rem', lineHeight: '20px' };
const MENUS = {
  MuiMenu: {
    styleOverrides: {
      root: {
        // `[role="menu"]`: a submenu drawn inside the menu (TermMenu.jsx).
        [POINTER_STYLE]: {
          '& .MuiMenu-list, & [role="menu"]': { paddingTop: DENSE_SIZES.menuPad, paddingBottom: DENSE_SIZES.menuPad },
          '& .MuiMenu-list > .MuiDivider-root, & [role="menu"] > .MuiDivider-root': MENU_DIVIDER,
        },
      },
    },
  },
  MuiMenuItem: {
    styleOverrides: {
      root: {
        [POINTER_STYLE]: {
          minHeight: DENSE_SIZES.menuItem, paddingTop: 4, paddingBottom: 4, ...MENU_TEXT,
          '& .MuiListItemText-root': { marginTop: 0, marginBottom: 0 },
          '& .MuiListItemText-primary': MENU_TEXT,
          '& .MuiListItemIcon-root': { minWidth: 32 },
          '& > .MuiSvgIcon-root, & .MuiListItemIcon-root .MuiSvgIcon-root': { width: DENSE_SIZES.icon, height: DENSE_SIZES.icon },
          '& + .MuiDivider-root': MENU_DIVIDER,
        },
      },
    },
  },
};

// In-app notices (Notice.jsx; "In-app notices" in docs/design/toast.md): the platform's notification look instead of the MD2 snackbar (a choice of this
// project, AGENTS.md). One material for banners, cards and capsules: a translucent dark surface with a blur behind it, and the same colour solid where
// the browser cannot blur (`solid`); a hairline border; the corner radii of a phone banner, a computer card and a capsule; the icon tile; the width of
// a card; the rows of the action list; `lifted`: the stronger shadow of the study bubble while a long press holds it up to move it. Read as `theme.notices`.
const NOTICES = {
  surface: 'rgba(44, 44, 48, 0.86)', solid: 'rgb(44, 44, 48)', blur: 'blur(24px) saturate(1.6)', border: 'rgba(255, 255, 255, 0.12)',
  shadow: '0 8px 24px rgba(0, 0, 0, 0.5)', lifted: '0 16px 40px rgba(0, 0, 0, 0.6)', dim: 'rgba(0, 0, 0, 0.4)', tile: 'rgba(255, 255, 255, 0.16)', row: 'rgba(255, 255, 255, 0.12)',
  notesHeight: 'min(200px, 30vh)', // the list of what newer versions bring, in the notice of a downloaded update
  radius: { banner: 22, card: 16, capsule: 22, tile: 10, group: 14 }, tileSize: 38, cardWidth: 352, capsuleHeight: 44, rowHeight: 46, edge: 8,
};

// The terminal's mouse handle (MouseBall.jsx; "Look" in docs/design/page-terminal-mouse-ball.md): the colours of the Android floating ball it takes its look
// from (BallView.kt, removed in v2.241.0): the slate disc (80% opaque at rest, opaque and a touch lighter while a finger is on it), the light ring that also
// makes the wheel's rims and tabs, the dark outline and ribs, the wheel's body. The ring and the wheel are always opaque. Read as `theme.mouseHandle`.
// `study`: the look of the handle in Study mode (the fan's Study button on; "The ball" in docs/design/study-spelling.md): a blue-tinted disc and wheel, and the ring that
// fills with the words done today (blue 200 on its faint track); `badge` is the due count of the Scroll look (the primary colour with dark text).
const MOUSE_HANDLE = {
  disc: '#323946', discRest: 0.8, touched: '#3A4250', ring: '#E3E8F0', outline: '#1C2229', wheel: '#4A5462',
  study: { disc: '#2A3F5A', wheel: '#4A5E78', ring: blue[200], track: 'rgba(144, 202, 249, 0.28)', badge: blue[200], badgeText: '#0b1a2a' },
};

// The long-press fan of the mouse handle (HandleFan.jsx; "The long-press fan" in docs/design/page-terminal-mouse-ball.md): one hue per kind of button, taken
// from the owner's reference picture and the Android ball's fan (no red): blue the handle's tools (MUI blue 700), green text and view (green 700), amber typing
// and sending, teal T-Agent's places (teal 600), slate the handle itself (the family of the handle's disc). White icons on filled round buttons (all of them
// with white text at 3:1 or better as large UI parts). `ring`: the ring that fills around a stay-down button, `guide`: the faint dotted arcs, `scrim`: the dimming
// of the terminal behind the fan, `shadow`: the buttons' shadow, `pill`: the label's surface (the notice material of `theme.notices`).
// Read as `theme.handleFan`.
const HANDLE_FAN = {
  tool: '#1976d2', view: '#388e3c', input: '#c28a14', app: '#00897b', handle: '#5f6b7a',
  icon: '#fff', ring: blue[200], track: 'rgba(255, 255, 255, 0.25)', guide: 'rgba(255, 255, 255, 0.14)', scrim: 'rgba(0, 0, 0, 0.4)',
  shadow: '0 3px 8px rgba(0, 0, 0, 0.55)', lifted: '0 4px 10px rgba(0, 0, 0, 0.6)',
};

// Claude chat ("The look" in docs/design/claude-chat-page.md; the owner's approved design "Quiet", 2026-12-24): a reading column in the middle of the
// session area, the person's message in a small block on the right, answers as plain text. `chat` is the prose (on 1.5), `chatMono` code, tool
// lines and paths (on a 20px line); both are the size of the terminal's text, `CHAT_SIZE` (the owner's request, 2026-12-26). `theme.chat`: the column, the room at its sides (`gutterTouch` in touch input mode), the dark surfaces of the chat (page, code,
// cards, the person's message), the hairline of the request card, the radii, the height of a step row, and the `accent` dot of a request that waits (its halo is
// `notice.main`). The chat's bottom is its input box and the two rows under it (`box`; "The input box and the rows under it" there). The box takes
// `code`, `line`, `lineFocus`, `shadow` and `radius.composer` (`radius.card` in touch input mode); only the classic composer (the switch "Input line over
// the prompt" off) uses `radius.composerTouch` and `status`.
// The family the terminal draws with (h5.js `TERMINAL_FONT_FAMILY`, the same literal).
const TERMINAL_FONT = 'Menlo, Monaco, "Courier New", monospace';
// The same family for the small fact lines of a screen (News: source, time, addresses).
export const MONO_FONT = TERMINAL_FONT;
// The size of the chat's text with a pointer and in touch input mode: the same numbers as h5.js `terminalFontSize`, so that a terminal session and a
// chat session have text of one size (test/chat-text-size.test.js keeps them equal). `CHAT_TEXT` is that size as a style, for a part of the chat that
// sets no typography variant.
export const CHAT_SIZE = { pointer: 13, touch: 12 };
export const CHAT_TEXT = { fontSize: `${CHAT_SIZE.pointer}px`, [TOUCH]: { fontSize: `${CHAT_SIZE.touch}px` } };
const CHAT_TYPE = {
  chat: { ...CHAT_TEXT, lineHeight: 1.5, letterSpacing: 0, fontWeight: 400 },
  chatMono: { fontFamily: TERMINAL_FONT, ...CHAT_TEXT, lineHeight: '20px', letterSpacing: 0, fontWeight: 400 },
};
// The room at the sides in touch input mode: one line for the conversation, the border of the input box, the rows under it and what stands on the box (the
// owner's request, 2026-12-28).
const GUTTER_TOUCH = 12;
// The bottom padding that leaves `px` free above a phone's home indicator.
export const safeFoot = px => `calc(env(safe-area-inset-bottom) + ${px}px)`;
// The chat's input box and the two rows under it ("The input box and the rows under it" in docs/design/claude-chat-composer.md). The `Touch` values are for
// touch input mode. `side`: the room beside the box on a session area narrower than the column (to touch the conversation's
// own, `gutterTouch`, at every width; `textTouch`: the draft from the box's border there); `padY` / `padRight`: inside the box (its left side is
// computed, so the draft stands on the conversation's text); `textLine` / `textLineTouch`: a line of the draft; `line`: the height of one line of the field; `control` /
// `icon`: "+" and the microphone (`controlWidth`: their width to touch); `mark` / `markIcon`: the round send and Stop, `markGap` the room left of them;
// `tap`: the least tap area; `thumb`: a waiting image, `thumbGap` under them; `rowFont` / `row`: the two rows' text and height; `rowGap` between the
// box and the rows, `above` the box, `below` the rows (`belowKeyboard` while the soft keyboard is up); `requestSide`: the room beside a request card
// on a narrow touch screen.
const CHAT_BOX = {
  side: 8, sideTouch: GUTTER_TOUCH, textTouch: 12, padY: 7, padYTouch: 0, padRight: 9, padRightTouch: 2, textLine: 20, textLineTouch: 18, line: 28, lineTouch: 36,
  control: 28, controlWidthTouch: 40, controlGap: 2, controlGapTouch: 4, icon: 18, iconTouch: 20, mark: 28, markIcon: 16, markGap: 2, tap: 44,
  thumb: 56, thumbGap: 8, rowsGap: 2, rowsGapTouch: 4, rowFont: 12, row: 18, rowTouch: 20, rowGap: 6, rowGapTouch: 8, above: 4, aboveTouch: 2, below: 8, belowKeyboard: 4, requestSide: 12,
};
const CHAT = {
  box: CHAT_BOX,
  column: 760, side: 320, sideRoom: 640, progress: 4, gutter: 16, gutterTouch: GUTTER_TOUCH,
  // The suggested next message, one line over the input box ("The composer" in docs/design/claude-chat-composer.md; prototype pr-wmax5f5lnm).
  // `room`: what the conversation always keeps empty at its end for it, beyond its own padding; `bottom`: from the conversation's edge; `tap`: the
  // height of its buttons to touch.
  suggestion: { height: 32, heightTouch: 40, tap: 44, room: 24, roomTouch: 32, bottom: 2, bottomTouch: 4, radius: 8, radiusTouch: 10, text: 13, textTouch: 12, key: 11, button: 32, buttonTouch: 44, edit: 40, editTouch: 48, disc: 24, discTouch: 28, icon: 14 },
  // `!` commands ("Shell commands" in docs/design/claude-chat-commands.md; prototype pr-rhvaqqflp7): the shell mark and the box in shell mode, and the rule
  // left of the output.
  shell: { mark: pink[200], rule: 2 },
  // Find in chat (docs/design/claude-chat-history.md): a match, the current one and the chosen result's row.
  find: { mark: 'rgba(144, 202, 249, 0.28)', current: blue[200], row: 'rgba(144, 202, 249, 0.14)' },
  code: '#1e1e1e', card: '#232323', bubble: '#2c2c2c', raised: '#333333', line: 'rgba(255, 255, 255, 0.16)', lineFocus: 'rgba(255, 255, 255, 0.32)',
  body: 'rgba(255, 255, 255, 0.9)', codeInline: '#c5ddf5', accent: blue[400], shadow: '0 2px 10px rgba(0, 0, 0, 0.35)',
  radius: { message: 8, composer: 14, composerTouch: 8, request: 16, card: 12, inner: 8, chip: 18 },
  // A referenced file of an answer ("Files in an answer" in docs/design/claude-chat-page.md): the thumbnail's height and least width, the least height
  // of a very wide picture's frame, the least width of a caption, the space between files, and a file chip's height.
  file: { thumb: 120, thumbMin: 80, thumbLow: 24, captionMin: 120, gap: 8, chip: 32, chipTouch: 44 },
  // A picture of the person's message ("Pictures of the person's messages" there): the thumbnail's height, the most and the least width (the least
  // is the tap area) and the space between.
  sent: { height: 80, width: 160, least: 44, gap: 8 },
  // Decisions that wait for the person ("The page" in docs/design/claude-chat-decisions.md; the owner's request of 2026-12-28, prototype
  // pr-n7acmc58ij, the strip of its variant A). `text`: the labels (the notice colour is too dark for text on the dark ground); `dot`: the strip's dot
  // and the block's rule; `button` / `stripButton`: the drawn height of an option, whose tap area is 44px in touch input mode; `strip`: the strip's
  // height; `list`: the most the list takes of the screen on a phone and in px on a computer.
  decision: { text: blue[200], dot: blue[400], label: 11, button: 28, stripButton: 24, stripButtonTouch: 26, strip: 32, stripTouch: 36, radius: 12, listPhone: '78dvh', list: 480 },
  // The lines of an opened group of background results stand behind a rule ("Grouped results" in docs/design/claude-chat-background.md).
  group: { rule: 2, indent: 10 },
  // What floats over the conversation and marks what is new (the owner's request, 2026-12-28; "Coming back to a session" in
  // docs/design/claude-chat-page.md). `height`: "Jump to latest" and "N new messages" (44px in touch input mode); `edge`: from the top or bottom;
  // `quiet`: the smaller "Updating…" capsule, `above` it while "Jump to latest" is there; `text`: the colour of the divider "New messages".
  pill: { height: 36, edge: 12, quiet: 28, quietText: 11, above: 68, text: blue[200] },
  // Reading help of an answer ("Reading help" in docs/design/claude-chat-page.md; the owner's request of 2026-12-28, prototype pr-a2jyryjp7t). `line`: the
  // dim line under the reply; `mark` / `markWidth` (dotted) of a word to learn, `seenWidth` (solid) of one that was looked up, `under` below its box;
  // `current` / `sentence`: the tints of the tapped word and of its sentence while the Chinese is shown; `width` / `edge` / `gap` / `radius` / `shadow`: the
  // popover (`edge`: from the screen's sides, `gap`: from the word's line); `title` / `text` / `meta` / `small`: its type. `pair`: the tint of a sentence and
  // its translated line; `outOfView`: the dim line at the conversation's edge that says where the partner is.
  help: {
    line: 28, mark: blue[200], markWidth: 2, seenWidth: 1.5, under: 2, current: 'rgba(144, 202, 249, 0.26)', sentence: 'rgba(255, 255, 255, 0.09)', tintRadius: 3,
    width: 300, edge: 8, gap: 8, radius: 8, shadow: '0 5px 15px rgba(0, 0, 0, 0.6)', title: 14, text: 13, meta: 12, small: 11,
    pair: 'rgba(144, 202, 249, 0.18)', outOfView: { height: 22, text: 11, ground: 'rgba(18, 18, 18, 0.94)' },
  },
  // Tap or Option+click translation and a selection's card (docs/design/claude-chat-tap-translate.md; the owner's approved prototypes pr-08b02o1ecs and
  // pr-1p52ks2quw): the tint of what is shown; `width` of a word's card, `wide` of a sentence's, a paragraph's or a selection's on a computer (a phone's is
  // the screen less 12px at each side); `maxDock` of the view's height when it fits neither above nor below; `selectionMax` of a selection's card.
  tap: { select: 'rgba(144, 202, 249, 0.28)', width: 300, wide: 420, edge: 8, gap: 8, radius: 8, shadow: '0 5px 15px rgba(0, 0, 0, 0.6)', title: 14, text: 13, meta: 11, maxDock: 0.4, selectionMax: '40vh' },
  // "English learning mode" ("English learning mode" in docs/design/claude-chat-page.md; the owner's request of 2026-12-28, prototypes
  // pr-yx3trsiwtv and pr-xwd6zoryj4). The check under the person's message: `text` / `line` its type, `rule` / `inset` the 2px rule at its left and
  // the room after it, `max` its width, `tint` / `tintWeight` the changed words, `button` / `buttonTouch` its text buttons (`pressedInset`: the tint
  // of a pressed one inside that box). The discussion: `sheet` the height of a phone's sheet, `coach` its dim line, `question` the block of a
  // question, `chip` / `chipRadius` the quick questions, `box` / `boxRadius` the input row.
  learn: {
    text: 12, line: 18, rule: 2, inset: 10, max: '92%', tintWeight: 600, button: 28, buttonTouch: 44, pressedRadius: 6, pressedInset: 11,
    sheet: '70dvh', coach: 11, question: { radius: 8 }, chip: 28, chipRadius: 14, box: 44, boxRadius: 12,
  },
  // Quick phrases, one row of chips over the input box ("Quick phrases" in docs/design/claude-chat-composer.md; the owner's approved prototype
  // pr-26k9se7shi): the row's height and the chip drawn in it (with a pointer, then `Touch`), its tap area, the chip's most width, the pencil at the
  // right, the fade at the right edge, and the tint of this task's phrases.
  phrases: { row: 34, rowTouch: 36, chip: 26, chipTouch: 28, tap: 44, radius: 8, text: 12, max: 220, gap: 6, pencil: 34, fade: 16, taskBorder: 'rgba(144, 202, 249, 0.45)', taskText: '#cfe6fb' },
  // The three favourite combinations over the model menu's rows ("Favourite combinations" in docs/design/claude-chat-page.md): the outlined buttons'
  // height with a pointer and to touch, the room between them and their text.
  favourites: { height: 32, heightTouch: 44, gap: 8, text: 13 },
  step: 32, status: 28, // the height of a step row, and of the classic composer's status line (its 1px hairline is on top of it)
};

// The state of a session ("The state of a session" in docs/design/page-task-list.md): the colours of its border: the open line, the turning arc (its
// tail, which is also the faint track, middle and head), the still arc of reduced motion and the breathing orange. MuiCssBaseline hands them to
// public/css/h5.css as custom properties.
const SESSION_STATE = {
  open: base.palette.success.main,
  runTail: alpha(base.palette.success.main, 0.24), runMid: alpha(base.palette.success.main, 0.65), runHead: '#b9f6ca',
  runStill: base.palette.success.main, need: base.palette.warning.main,
};

// The input row over the prompt ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md): no mark of its own over a program's input;
// the caret says whose input it is: ours is a thin caret of the open session's green (`ours`). `hint`: the row's placeholder. `send`: the send arrow. `icon`: the size of the row's controls, drawn in a `tap` wide box with a pointer. In touch
// input mode a control's tap area is `tapTouch` high around the row and `widthTouch` wide: the controls are icon buttons side by side in one row, which may be
// 32px wide, their 44px height kept, next to each other with no gap and no overlap (the owner's decision, 2026-12-27; "Touch targets" in docs/design/theme-choices.md). `noteMs`: how long the caption "Terminal's input" stays after a fold on a touch screen.
// `rule`: the rule a grown draft draws over the prompt. Also read by a chat's rows under its input box
// ("The input box and the rows under it" in docs/design/claude-chat-composer.md): `footer`: their text; `model` (and the plan's usage), `effort`, `tasks` and
// `mode`: the parts Claude Code colours there (a mode that is not named is in the colour of the row).
// The layers of the page's own parts that lie over the terminal, in the stacking context of `#h5-app` ("Layers" in docs/design/page-terminal-mouse-ball.md; the
// owner's decision, 2026-12-25): the input row over the prompt, the mouse handle one above it, and what covers the handle one above that (a saved commands
// list of the bottom bar, a request card, the terminal's banners and covers; also written in public/css/h5.css). Among those, from `overHandle` up, the order
// they had before the handle was raised holds: a failed part, the copy bar and the request card (+0), the reconnect banner and a card with no room (+1), "in use
// on another device" (+2, h5.css), the view switch over it (+3). MUI's own layers (1100 and up) are far above.
export const LAYER = { row: 6, handle: 7, overHandle: 8 };
const INPUT_ROW = {
  ours: SESSION_STATE.open, hint: base.palette.text.disabled, send: base.palette.primary.main,
  icon: 14, tap: 24, tapTouch: 44, widthTouch: 32, noteMs: 1600,
  rule: '#888888', footer: '#999999', model: base.palette.warning.light, effort: grey[200], tasks: base.palette.info.main,
  mode: { auto: base.palette.warning.main, bypassPermissions: base.palette.error.main },
};

// The shell notebook ("The look" in docs/design/shell-notebook-page.md; the owner's decision, 2026-12-25, prototypes pr-4zsxv8rfwz and
// pr-ywxjd9nkbt): a terminal whose history can be edited. Read as `theme.notebook`; the view is plain DOM, so every value is also a CSS variable
// `--h5-nb-<name>` on :root (scripts/notebook/notebook.css). The font, its size and the row height are the terminal's, passed to the view by the
// page. `command` / `output` / `dim`: the three text levels; `ok`, `error`, `stopped`: the prompt mark; `resultFailed`: the result's words;
// `rule`, `footer`, `caret`, `send`: the prompt row, as the input row's; `pad`: the side room (`padTouch` in touch input mode); `columns`: the
// widest the transcript gets, in characters; `tap` / `tapTouch`: the box of a cell's and the row's controls; `selectWidth`: the rule of the
// selected cell and of a failed output.
const NOTEBOOK = {
  bg: base.palette.background.default, paper: '#1e1e1e', menu: '#2c2c2c', hover: base.palette.action.hover, divider: base.palette.divider, scrim: 'rgba(0, 0, 0, 0.32)',
  shadow: '0 8px 24px rgba(0, 0, 0, 0.55)', radius: '8px',
  command: base.palette.text.primary, output: base.palette.text.secondary, dim: base.palette.text.disabled, primary: base.palette.primary.main,
  ok: base.palette.success.main, error: base.palette.error.main, stopped: base.palette.warning.main, resultFailed: base.palette.error.light,
  keyword: base.palette.primary.main, string: '#a5d6a7', variable: '#ce93d8',
  rule: INPUT_ROW.rule, footer: INPUT_ROW.footer, caret: INPUT_ROW.ours, send: INPUT_ROW.send,
  ui: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif', text: '14px', textLine: 1.5, small: '12px',
  pad: '12px', padTouch: '8px', columns: 120, tap: `${INPUT_ROW.tap}px`, tapTouch: `${INPUT_ROW.tapTouch}px`, menuRow: `${DENSE_SIZES.menuItem}px`, selectWidth: '2px',
};
const NOTEBOOK_VARS = Object.fromEntries(Object.entries(NOTEBOOK).map(([name, value]) => [`--h5-nb-${name.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`, String(value)]));

// The page's own on-screen keyboard ("Terminal on-screen keyboard" in docs/design/page-terminal-and-bottom-bar.md; the owner's request, 2026-12-25,
// prototype pr-0jpnh375gl): flat keys on the terminal's surface in the terminal's font. Read as `theme.osk`. `key` high (the gaps between the keys
// belong to them: `rowGap`, `keyGap`), `padX` / `padBottom` around the rows; `letter`, `label` (a function key), `space` (the word on the Space key)
// are font sizes and `icon` the icon of a function key. `fill` a letter key and Space, `fnFill` a function key, `tint` Enter and Shift while on,
// `down` a pressed key. `topRow` / `topIcon`: the row of terminal keys on top of the terminal's keyboard (key-pad.jsx `OskKeys`).
const OSK = {
  font: TERMINAL_FONT, surface: 'var(--h5-bg)', key: 42, radius: '6px', letter: '18px', label: '13px', space: '11px', icon: 20,
  rowGap: 6, keyGap: 5, padX: 4, padBottom: 8, topRow: 40, topIcon: 18,
  fill: base.palette.action.hover, fnFill: 'rgba(255, 255, 255, 0.04)', tint: alpha(base.palette.primary.main, 0.16), down: 'rgba(255, 255, 255, 0.24)',
};

// The web links of a task ("The page" in docs/design/task-links.md; the owner's approved prototypes pr-6nb1hg2ubl and pr-ame0a4je20, 2026-12-24): the
// computer's link bar under the session header (`bar`, `barTouch` in touch input mode), its items (`item` high with a `icon` link icon and `fontSize`
// text, at most `maxWidth` wide) and the width of the Links menu.
const TASK_LINKS = { bar: 26, barTouch: 44, item: 24, maxWidth: 140, icon: 14, fontSize: 12, gap: 4, menu: 320, dialog: 560 };

// Lists of things on a Settings page (SettingRows.jsx `ThingRow`, `AddRow`, `LogRow`; "Lists of things" in docs/design/settings-rows.md), read as
// `theme.settingsLists`: `warnTint`: the warning colour's share in the row of a thing that needs a look; `eventTime` / `eventWhat`: the widths of the
// time and of the words of a line of a log on a computer; `chip`: the height and font size of a chip beside a thing's name.
export const SETTINGS_LISTS = Object.freeze({ warnTint: 0.12, eventTime: 108, eventWhat: 200, eventPad: 4, chip: { height: 20, fontSize: 12 } });

// A T-Attention item that needs the person, as an ask ("The page" in docs/design/attention-updates.md; the owner's request, 2026-12-25, prototypes
// pr-57nhjdp89g and pr-hugpo0xkgd). Read as `theme.ask`: the lines of its text and detail, the kind label's height and font size, the buttons with a
// pointer and their least tap height, the command block, and the width under which the title takes a line of its own.
const ASK = { textLines: 4, detailLines: 2, label: 18, labelSize: 11, button: DENSE_SIZES.button, tap: 44, code: 'rgba(0, 0, 0, 0.32)', mono: TERMINAL_FONT, narrow: 520 };
// The inbox page ("The inbox page" in docs/design/mail.md; the owner's approved prototype pr-ggz4sqkpn3, 2026-12-29). Read as `theme.mail`. A row is
// two lines: `row` high with a pointer and `rowTouch` in touch input mode, its lines `line` / `lineTouch`; `gutter` holds the `dot` of an unread one.
// `mark` is the bar beside an account's name (`accounts`: the colour of each name of lib/mail-presets.js COLORS), `hover` the buttons of a row under
// the pointer, `search` / `choice` the list head (`choiceWidth*`: the mailbox choice), `group` a date heading.
const MAIL = {
  row: 48, rowTouch: 60, line: 20, lineTouch: 22, gutter: 20, dot: 8, snippet: 13, account: 11, clip: 14, group: 28, groupText: 11,
  mark: { width: 3, height: 10, radius: 2 },
  hover: { button: 28, icon: 18, background: '#2c2c2c' },
  choice: 28, choiceTouch: 44, search: 44, choiceWidth: 128, choiceWidthTouch: 136, note: 32, noteTouch: 44,
  accounts: { blue: '#64b5f6', teal: '#4db6ac', orange: '#ffb74d', pink: '#f48fb1', purple: '#ce93d8', green: '#81c784', amber: '#ffd54f', cyan: '#4dd0e1' },
};

// The frame of Settings ("The Settings home" in docs/design/apps-and-navigation.md; the owner's request, 2026-12-25, prototypes pr-dn7f52ia85 and
// pr-sxcmyw02at). Read as `theme.settingsFrame`. `foot`: the foot of the list with a pointer (`footTouch`: the least height of its buttons in touch
// input mode and on a phone); `badge`: a group's note as a count; `column`: the widest a group's page is on a computer; `index`: "On this page"
// (SettingsIndex.jsx: drawn from `paneMin` of the pane's width and `minParts` headings on; `top`: the room above it, `inset`: the room above a
// heading that was scrolled to, `line`: how far under the top of the pane a heading counts as at the top); `row` and `heading`: a row of the
// phone's first page and the line of a section's name there.
const SETTINGS_FRAME = {
  foot: 40, footTouch: 44,
  badge: { height: 18, fontSize: 11, background: alpha(base.palette.warning.main, 0.16) },
  column: 768,
  backInset: 8, // a page's back line: its icon stands on the title's left edge
  index: { width: 200, gap: 24, paneMin: 1040, minParts: 3, fontSize: 13, top: 64, inset: 12, line: 64 },
  row: 48, heading: 36,
};

// The assignees of T-Attention ("The page" in docs/design/attention-assignees.md; the owner's approved prototypes pr-c5p75quc3u and pr-hg12jcon0h,
// 2026-12-27). Read as `theme.assignees`: the column's width, the tile with a pointer and in touch input mode, the height of its target, the tile's
// corner (the kind tile's), the short label's font size, how long a press records after, how far the pointer goes from the button to cancel, and the
// widths of the command box and of the listening box beside the button.
const ASSIGNEES = Object.freeze({ column: 48, tile: 28, touchTile: 32, target: 44, radius: '4px', label: 10, holdMs: 400, away: 60, box: 360, listening: 280, glyph: 18, stewardGap: 8 });

// The Recent row, the last row of the session page in touch input mode ("Recent row" in docs/design/session-switcher.md; the owner's decision,
// 2026-12-28, the approved prototype pr-5zs3j4ys2b; flat tiles by the owner's request, 2026-12-31). Read as `theme.recentRow`: the row's height, a
// tile's height (`tile`), least width, inner padding and corners (the shape of the kind tile and of T-Attention's assignee tiles, no fill), the width
// of its border (which draws the session's state, `theme.sessionState`), the gap between tiles (the tap area is the tile and the gap wide and `height`
// high, side by side), the room at the row's ends, the free room under the row (on top of the safe area; none while a keyboard or another bar is under
// it), the tile's text, the bar of the current session, the hold that records, how far the finger goes from the tile to cancel, how far a press moves
// before it is a scroll, how far up a pull must go for the sheet to open (`open`, or `openShare` of its way; a quick flick `flick`), and the listening box's width.
// `openFade` is the opacity of the green border of a session that is only open and not the current one, so that running and waiting ones stand out
// (the owner's decision, 2026-12-31, prototype pr-r6odi24xt6, variant "A, 40%"); the current one's stays full, as do the other places that draw it.
const RECENT_ROW = Object.freeze({ height: 44, tile: 28, width: 34, inline: 6, radius: '4px', line: 1, openFade: 0.4, gap: 6, pad: 12, below: 8, font: 12, weight: 500, bar: 2, holdMs: 400, away: 60, slop: 8, open: 96, openShare: 0.25, flick: 16, box: 280 });

// The desk of T-Attention ("The desk on the page" in docs/design/attention-desk.md; the owner's request, 2026-12-27, prototypes pr-c5p75quc3u and
// pr-hg12jcon0h). Read as `theme.desk`: the list column and the reading column of a computer, a row of one line with a pointer and in touch input
// mode, the height of a section's heading, the block's padding and corner, the size of a part's heading and of the question, the capture row and its
// controls, the state tile, the round check box of a task of one's own, and the tile of the speak box's corners.
const DESK = Object.freeze({
  list: 400, reading: 760, gutter: 32, row: 32, rowTouch: 44, head: 32, capture: 48, field: 32, control: 28, blockPad: 16, blockRadius: 8,
  heading: 11, question: 15, title: 16, tile: 20, check: 18, speakRadius: 14, speakRadiusTouch: 12, speak: 44, speakTouch: 38,
});

const OPTIONS = {
  palette,
  mail: MAIL,
  desk: DESK,
  assignees: ASSIGNEES,
  // The voice conversation with T-Attention's steward (AttentionSteward.jsx): the size of its icons and the lines of heard text the bar shows.
  stewardVoice: Object.freeze({ icon: 20, lines: 2 }),
  // "Who is working" in the steward's pane (AttentionWho.jsx): a computer's rows of 32px with a 20px tile, the columns tile, name, state, task, step,
  // "N more" and time; a phone's 44px line and the two-line 44px rows of its sheet with 28px tiles (prototypes pr-p2wczqs1i9 and pr-rxrdyrdo9x).
  whoWorks: Object.freeze({
    head: 32, row: 32, rest: 28, tile: 20, line: 44, sheetRow: 44, sheetTile: 28, maxHeight: '40vh',
    columns: '28px minmax(64px, max-content) minmax(40px, max-content) minmax(0, 1fr) minmax(0, 128px) minmax(44px, max-content) minmax(76px, max-content)',
  }),
  recentRow: RECENT_ROW,
  taskMark: TASK_MARK,
  settingsFrame: SETTINGS_FRAME,
  taskLinks: TASK_LINKS,
  ask: ASK,
  sessionState: SESSION_STATE,
  inputRow: INPUT_ROW,
  osk: OSK,
  notebook: NOTEBOOK,
  typography: CHAT_TYPE,
  dense: DENSE_SIZES,
  notices: NOTICES,
  chat: CHAT,
  mouseHandle: MOUSE_HANDLE,
  handleFan: HANDLE_FAN,
  settings: SETTINGS_ROWS,
  // The scrim of a phone's top layers (TopLayer.jsx, MindmapLayer.jsx): 32% black.
  layerScrim: 'rgba(0, 0, 0, 0.32)',
  settingsLists: SETTINGS_LISTS,
  components: {
    ...DIALOGS,
    ...MENUS,
    MuiCssBaseline: { styleOverrides: { ':root': { '--h5-press': base.palette.action.focus, '--h5-open': SESSION_STATE.open, '--h5-run-tail': SESSION_STATE.runTail, '--h5-run-mid': SESSION_STATE.runMid, '--h5-run-head': SESSION_STATE.runHead, '--h5-run-still': SESSION_STATE.runStill, '--h5-need': SESSION_STATE.need, ...NOTEBOOK_VARS } } },
    MuiTypography: { variants: TEXT_COLORS },
    // A link is a control: MUI's Link tints while held, as the hand-made ones do (PRESS).
    MuiLink: { styleOverrides: { root: PRESS } },
    // A disabled button is grey whatever its colour was (the study bubble's "I don't know" after a reveal looked blue), and a ripple a tap left on it is gone at once.
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: { root: { textTransform: 'none', borderRadius: 8, fontWeight: 500, letterSpacing: 0, [TOUCH]: { minHeight: 44 }, '&.Mui-disabled': { color: base.palette.action.disabled, '& .MuiTouchRipple-root': { display: 'none' } } } },
    },
    MuiIconButton: { styleOverrides: { root: FINGER } },
    MuiToggleButton: { styleOverrides: { root: { textTransform: 'none', borderRadius: 8, ...FINGER } } },
    // A grouped toggle button lies 1px over the one before it (the shared border), so the one before keeps 43px: 45px leaves each 44px.
    MuiToggleButtonGroup: { styleOverrides: { grouped: { [TOUCH]: { minWidth: 45 } } } },
    // A clickable chip keeps its 24 to 32px look and gets a 44px tall target (HIT_44), at least 44px wide.
    MuiChip: { styleOverrides: { root: { [TOUCH]: { '&.MuiChip-clickable': { minWidth: 44, ...HIT_44 } } } } },
    MuiListItemButton: { styleOverrides: { root: { [TOUCH]: { minHeight: 44 } } } },
    MuiCheckbox: { styleOverrides: { root: { [TOUCH]: { padding: 10 } } } },
    MuiOutlinedInput: { styleOverrides: { root: { borderRadius: 8, [TOUCH]: { minHeight: 44 } } } },
    // Settings (the settings part, Form.jsx): the cards of a group have the same 8px corners as the buttons and inputs.
    MuiCard: { styleOverrides: { root: { borderRadius: 8 } } },
  },
};

export const theme = createTheme(OPTIONS);

// ---- Reduced motion ("Motion" in docs/design/page-motion.md) ----
// With the system's "reduce motion" on, the page draws with this theme's reduced-motion twin (`themeFor(true)`; PageTheme.jsx
// switches as the setting changes, motion.mjs).
// MUI's own rule (`motion.reducedMotion: 'always'`) takes the movement out of every transition and animation it owns: slides, grows, zooms and collapses
// end at once, the tabs' indicator jumps, ripples and skeleton pulses are off, an indeterminate bar stands still. What would then pop is given a short
// opacity fade instead (`SoftFade`, SOFT_FADE ms): dialogs, menus, popovers, drawers and sheets, their scrims, snackbars and tooltips. A progress
// spinner keeps turning (its rotation only; the growing arc stands still): it is the motion that says "working".

// MUI's Fade with the short timing, kept even with reduced motion. It drops what a slide or a grow is given (direction, container, easing) and marks its
// element `data-motion="keep"`, so the global rule of h5.css leaves its fade alone. A sheet closed by a drag fades out where the finger left it; once
// gone, that move is taken off (a fade never moves it back, and the next opening would start there).
export const SoftFade = forwardRef(function SoftFade({ direction, container, easing, timeout, onExited, ...props }, ref) {
  const exited = node => {
    if (node && /^translate/.test(node.style.transform)) { node.style.transform = ''; node.style.transition = ''; }
    if (onExited) onExited(node);
  };
  return createElement(Fade, { ...props, ref, onExited: exited, timeout: SOFT_FADE, disablePrefersReducedMotion: true, 'data-motion': 'keep' });
});
// For a component that names its transition itself (a page that slides in, a menu that fades): MUI's Slide or Fade, and the short fade with reduced
// motion (a named transition is not replaced by the theme's defaults).
export const MotionSlide = forwardRef(function MotionSlide(props, ref) {
  return createElement(useReducedMotion() ? SoftFade : Slide, { ...props, ref });
});
export const MotionFade = forwardRef(function MotionFade(props, ref) {
  return createElement(useReducedMotion() ? SoftFade : Fade, { ...props, ref });
});
// A computer's popup that comes down from the top edge and goes back up (the command bar): MUI's Slide, immediate with reduced motion (the reduced theme).
export const TopSlide = forwardRef(function TopSlide(props, ref) {
  return createElement(Slide, { ...props, ref, direction: 'down' });
});
// A destination page that is a MUI modal (Settings, Learn and T-Attention on a phone): MD2 fade through ("The page's own motion" in docs/design/page-motion.md).
// MUI's Fade gives the opacity (in DURATION.pageIn with the decelerate curve, out in DURATION.pageOut with the accelerate curve: a CSS transition, so a
// change in the middle turns from where it is) and the page grows from 92% as it comes (a Web Animation of its transform).
const PAGE_TIMEOUT = { enter: DURATION.pageIn, exit: DURATION.pageOut };
const PAGE_EASING = { enter: EASING.decelerate, exit: EASING.accelerate };
const REDUCED_PAGE = { enter: SOFT_FADE.enter, exit: 0 };
export const FadeThrough = forwardRef(function FadeThrough({ direction, container, easing, timeout, onEnter, ...props }, ref) {
  const reduce = useReducedMotion();
  // Reduced motion: a short fade in, and gone at once (motion.mjs `play`, an exit).
  if (reduce) return createElement(Fade, { ...props, onEnter, ref, timeout: REDUCED_PAGE, disablePrefersReducedMotion: true, 'data-motion': 'keep' });
  const enter = (node, appearing) => {
    play(node, 'page-in', [{ transform: `scale(${PAGE_SCALE})` }, { transform: 'none' }], { duration: DURATION.pageIn, easing: EASING.decelerate });
    if (onEnter) onEnter(node, appearing);
  };
  return createElement(Fade, { ...props, ref, onEnter: enter, timeout: PAGE_TIMEOUT, easing: PAGE_EASING });
});
const FADING = { defaultProps: { slots: { transition: SoftFade } } };
const spin = keyframes`from { transform: rotate(0deg); } to { transform: rotate(360deg); }`;
let reduced = null;
function makeReducedTheme() {
  const components = OPTIONS.components;
  return createTheme({
    ...OPTIONS,
    motion: { reducedMotion: 'always' },
    components: {
      ...components,
      MuiDialog: { ...components.MuiDialog, ...FADING },
      MuiPopover: FADING,
      MuiMenu: { ...components.MuiMenu, ...FADING }, // Menu hands its own `slots.transition` (unset) to Popover, which would hide Popover's default
      MuiDrawer: FADING,
      MuiBackdrop: FADING,
      MuiSnackbar: FADING,
      MuiTooltip: FADING,
      MuiCircularProgress: { styleOverrides: { root: { variants: [{ props: { variant: 'indeterminate' }, style: { animation: `${spin} 1.4s linear infinite` } }] } } },
    },
  });
}
// The theme of the page for the setting: made on first use (most people never turn it on).
export function themeFor(reduce) {
  if (!reduce) return theme;
  if (!reduced) reduced = makeReducedTheme();
  return reduced;
}

// ---- A computer's dense layout (the owner's request, 2026-12-23) ----
// With a pointer on the wide layout the panel's title row is 40px and Settings is dense; touch input mode and a phone keep their sizes.
// `dense(styles)`: an `sx` part that applies only there. `denseTheme`: the theme of the Settings pages there (DenseTheme, PageTheme.jsx): small
// fields, switches and buttons, the page title in h6, card titles in subtitle2, text in body2.
export const DENSE_MEDIA = '@media (min-width: 900px)';
export const dense = styles => ({ [DENSE_MEDIA]: { 'html[data-input="pointer"] &': styles } });
const denseThemes = new WeakMap();
export function denseTheme(outer) {
  if (!denseThemes.has(outer)) {
    const small = { defaultProps: { size: 'small' } };
    const { h6, subtitle2, body2 } = outer.typography;
    denseThemes.set(outer, createTheme(outer, {
      typography: { h5: h6, subtitle1: subtitle2, body1: body2 },
      // The small field keeps MUI's 40px with the 14px text too.
      components: { MuiButton: small, MuiSwitch: small, MuiFormControl: small, MuiTextField: small, MuiOutlinedInput: { styleOverrides: { root: { minHeight: DENSE_SIZES.settingsField } } } },
    }));
  }
  return denseThemes.get(outer);
}
