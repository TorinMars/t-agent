import { useLayoutEffect, useState } from 'react';
import Box from '@mui/material/Box';
import { DURATION } from './motion.mjs';
import { isSwitching, panelOf } from './panels.mjs';

// The surface under the panel of the wide layout ("The panel" in docs/design/page-navigation.md): while one panel takes the place of another (the next one's chunk
// may still be on its way) the terminal does not show between them. It has the panel's rectangle and colour and nothing in it. When a panel opens from the session
// page it comes only after the panel's slide, so the slide is over the terminal as before.
export function PanelPlate({ state }) {
  const panel = state.wide ? panelOf(state) : null;
  const [solid, setSolid] = useState(false);
  useLayoutEffect(() => {
    if (!panel) { setSolid(false); return undefined; }
    if (isSwitching()) { setSolid(true); return undefined; }
    const timer = setTimeout(() => setSolid(true), DURATION.layerIn + 100);
    return () => clearTimeout(timer);
  }, [panel]);
  if (!panel || !solid) return null;
  return <Box id="h5-panel-plate" aria-hidden="true" sx={{ position: 'fixed', top: 0, right: 0, left: 'var(--h5-nav-width, 0px)', bottom: 'var(--h5-listen-bar, 0px)', zIndex: theme => theme.zIndex.drawer - 2, bgcolor: 'background.paper' }} />;
}
