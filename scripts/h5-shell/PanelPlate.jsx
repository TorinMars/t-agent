import { useCallback } from 'react';
import Box from '@mui/material/Box';
import { panelPlate } from './motion.mjs';
import { isSwitching, panelOf } from './panels.mjs';

// The surface under the panel of the wide layout ("The panel" in docs/design/page-navigation.md), in the panel's rectangle and colour with nothing in it. It is
// there at once: when a panel opens from the session page it slides down from the top as the panel does, so the opening is seen while the panel's chunk is still
// on its way and the content then comes into it; while one panel takes another's place the terminal does not show between them. It goes with the state, so the
// panel's way up is seen over the session page. The outer box keeps the plate and its shadow inside the panel's rectangle while it travels.
export function PanelPlate({ state }) {
  const panel = state.wide ? panelOf(state) : null;
  const slide = useCallback(node => panelPlate(node, { switching: isSwitching() }), []);
  if (!panel) return null;
  return (
    <Box sx={{ position: 'fixed', top: 0, right: 0, left: 'var(--h5-nav-width, 0px)', bottom: 'var(--h5-listen-bar, 0px)', zIndex: theme => theme.zIndex.drawer - 2, overflow: 'hidden' }}>
      <Box ref={slide} id="h5-panel-plate" aria-hidden="true" sx={{ width: '100%', height: '100%', bgcolor: 'background.paper', boxShadow: 16 }} />
    </Box>
  );
}
