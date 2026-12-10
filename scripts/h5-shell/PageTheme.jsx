import { ThemeProvider } from '@mui/material/styles';
import { useReducedMotion } from './motion.mjs';
import { themeFor } from './theme.mjs';

// The theme of every React root of the page (App.jsx and the dialogs drawn in roots of their own): the project theme, or its reduced-motion twin while
// the system's "reduce motion" is on. It changes while the page is open when the setting changes ("Motion" in docs/design/page-shell-and-columns.md);
// the lazy screens are drawn inside App's tree, so they follow too.
export function PageTheme({ children }) {
  const reduce = useReducedMotion();
  return <ThemeProvider theme={themeFor(reduce)}>{children}</ThemeProvider>;
}
