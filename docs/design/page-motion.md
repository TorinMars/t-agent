# The page: motion

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

## Motion

The page follows the system's "reduce motion" setting (`prefers-reduced-motion: reduce`: Reduce Motion on iPhone and Mac, "Remove animations" on Android, "Show animations" off on Windows) everywhere, through one rule, and it follows a change of the setting while it is open, without a reload (the user's request, 2026-12-10, after a review of Apple's interaction guidance). The rule in one line: what moves or scales goes, what fades stays (short), and what follows the finger keeps following it (direct manipulation is not animation).

**One door** (`scripts/h5-shell/motion.mjs`). The only place in code that reads the setting: one `MediaQueryList` for the page and one `change` listener on it, fanned out to its subscribers. `prefersReducedMotion()` (a question in code: a glide, a spring, a smooth scroll), `useReducedMotion()` (a component drawn again when the setting changes, on `useSyncExternalStore`), `subscribeReducedMotion(fn)`, `REDUCED` (the `@media` key of an `sx` block), and the numbers: `SOFT_FADE` (150 ms in, 100 ms out), `SPRING_MS` (200 ms) and `SPRING_EASING`. The plain scripts ask through `window.TAMotion` (`reduced()`, `subscribe()`); the shell module runs before them. `test/reduced-motion.test.js` fails when any other page source (the shell, `public/js`, `public/css`, the mind map and notebook sources; built bundles excepted) names `prefers-reduced-motion`; the only other allowed place is the global rule of `public/css/h5.css`.

**The theme** (`scripts/h5-shell/theme.mjs` `themeFor`, `scripts/h5-shell/PageTheme.jsx`). Every React root of the page draws inside `<PageTheme>` (App.jsx, and the dialogs that have roots of their own: the updated notice, the VS Code licence, the workflow run; the test above fails on a bare `ThemeProvider`). With the setting on it hands down the theme's reduced-motion twin, made on first use; the lazy screens are drawn inside App's tree, so they follow. What each kind does with the setting on:

| Kind | With reduce motion |
| --- | --- |
| Dialogs, menus, popovers, drawers and bottom sheets, their scrims, snackbars, tooltips | A short opacity fade in place (`SoftFade`: MUI's Fade at `SOFT_FADE`, `disablePrefersReducedMotion`, its element marked `data-motion="keep"`); no slide, no grow, no zoom. A dialog or sheet never pops. |
| Components that name their transition (Settings' pages, Learn's pages, the Listen page, the session row's popup, the switcher) | `MotionSlide` / `MotionFade` of the theme: MUI's Slide or Fade normally, `SoftFade` with the setting. |
| Collapses (accordions, folding sections), the tabs' indicator | Change at once (MUI's own `motion.reducedMotion: 'always'`). |
| Ripples, skeleton pulses, an indeterminate progress bar | Off; the bar stands still (MUI). |
| A circular progress spinner | Keeps turning (its rotation; the growing arc stands still): it is what says "working". The notebook's spinner turns slower (3 s). |
| The page's own CSS transitions and animations | End at once (the global rule below). |
| Parts that move in code (the mouse ball's glide, the list and column drags' slides, the bar over the terminal, notices, smooth scrolls of the columns and the outline) | Decide through `prefersReducedMotion()`: no glide, no slide, no spring, `behavior: 'auto'`; the notices fade instead of sliding. |
| A drag that follows the finger (a sheet, a list row, a column, a notice, the mouse ball) | Still follows the finger 1:1; only the spring or settle after the let-go is gone. |

**The global rule** (`public/css/h5.css`, first block). Inside `@media (prefers-reduced-motion: reduce)` every element and its `::before` / `::after` get `transition-duration: 0s`, `animation-duration: 0s`, one iteration, no delays and `scroll-behavior: auto`, all `!important` (an inline transition of a component is covered too). An animation still ends in its end state and still sends `animationend`. Named exceptions: `[data-motion="keep"]` (an element that handles the setting itself and keeps only a short opacity fade: `SoftFade`'s elements, the notices), `.MuiCircularProgress-root` and `.nb-spinner` (spinners), `.xterm` and everything in it (the terminal's cursor blinks as the person set it). A new element that wants its own reduced motion marks itself `data-motion="keep"` and asks `motion.mjs`.

**Cost**: one media query listener for the page; the theme switches only when the setting changes (the whole tree is drawn again once).

**Tests**: `test/motion-and-sheets.test.js` (one list and one listener, the change seen, Safari's `addListener`), `test/reduced-motion.test.js` (the audit, the global rule and its exceptions, `PageTheme`), `scripts/test-h5-motion-sheets-browser.cjs` (with the setting emulated: a dialog, a menu and a sheet fade and do not slide or grow, the page's own transitions and animations end at once, a spinner and a `keep` element are left alone; without it they slide and grow as before; the setting turned on and off while the page is open), and the reduced-motion parts of the switcher, notices, task order, session order, columns, clipboard bar and draft bar scripts.

**Not proven here** (a real device): iOS Safari and the Home Screen app with Reduce Motion turned on and off while the page is open; Android Chrome and the Android app's web view with "Remove animations" (whether the web view reports the system setting at all); macOS Safari and the Mac app.
