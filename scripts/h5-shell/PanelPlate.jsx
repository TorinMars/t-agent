import { useCallback } from 'react';
import Box from '@mui/material/Box';
import { panelIn } from './motion.mjs';
import { isSwitching, panelOf } from './panels.mjs';

// The surface under the panel of the wide layout ("The panel" in docs/design/page-navigation.md), in the panel's rectangle and colour with nothing in it. It is
// there at once: when a panel opens from the session page it fades in as the panel does, so the opening is seen while the panel's chunk is still on its way and the
// content then comes into it; while one panel takes another's place the terminal does not show between them. It goes with the state, so the panel's fade out is
// over the session page.
export function PanelPlate({ state }) {
  const panel = state.wide ? panelOf(state) : null;
  const fadeIn = useCallback(node => { if (node && !isSwitching()) panelIn(node); }, []);
  if (!panel) return null;
  return <Box ref={fadeIn} id="h5-panel-plate" aria-hidden="true" sx={{ position: 'fixed', top: 0, right: 0, left: 'var(--h5-nav-width, 0px)', bottom: 'var(--h5-listen-bar, 0px)', zIndex: theme => theme.zIndex.drawer - 2, bgcolor: 'background.paper' }} />;
}
