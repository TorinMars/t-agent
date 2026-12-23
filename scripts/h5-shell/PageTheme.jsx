import { ThemeProvider } from '@mui/material/styles';
import { useReducedMotion } from './motion.mjs';
import { denseTheme, themeFor } from './theme.mjs';

// The theme of every React root of the page (App.jsx and the dialogs drawn in roots of their own): the project theme, or its reduced-motion twin while
// the system's "reduce motion" is on. It changes while the page is open when the setting changes ("Motion" in docs/design/page-motion.md);
// the lazy screens are drawn inside App's tree, so they follow too.
export function PageTheme({ children }) {
  const reduce = useReducedMotion();
  return <ThemeProvider theme={themeFor(reduce)}>{children}</ThemeProvider>;
}

// The dense theme of a computer's Settings (theme.mjs `denseTheme`), over the page's theme; `on: false` passes that one through (the tree stays).
const same = outer => outer;
export function DenseTheme({ on, children }) {
  return <ThemeProvider theme={on ? denseTheme : same}>{children}</ThemeProvider>;
}
