// The state of a session as a border around its kind tile, or around a small empty tile where there is no kind tile ("The state of a session" in
// docs/design/page-task-list.md). The looks are session-look.mjs; the borders and their two loops are CSS in public/css/h5.css (`.h5-ind`), so many
// rows cost one set of keyframes and no timer.
import React, { useMemo } from 'react';
import Box from '@mui/material/Box';
import { phaseDelay } from './session-look.mjs';

// The style that sets an element's loop to the page's clock, taken once per look.
function usePhase(look) {
  return useMemo(() => { const delay = phaseDelay(performance.now(), look); return delay ? { '--h5-phase': delay } : undefined; }, [look]);
}

// The border, inside a tile (which is `position: relative`). 'off' draws none; null (nothing known yet) draws nothing at all.
export function TileState({ look }) {
  const phase = usePhase(look);
  return look ? <span className="h5-ind" data-look={look} aria-hidden="true" style={phase} /> : null;
}

// A small empty rounded square in the tile's shape with the same border: the end of a task row, a T-Attention session chip, "Next session that needs
// you". `data-look` is on the square too.
export const StateSquare = React.forwardRef(function StateSquare({ look, size = 12, sx, children, ...rest }, ref) {
  return (
    <Box ref={ref} component="span" data-look={look} {...rest} sx={[{ position: 'relative', flex: '0 0 auto', display: 'inline-block', width: size, height: size, borderRadius: 0.5, bgcolor: 'action.hover' }, sx]}>
      {children}
      <TileState look={look} />
    </Box>
  );
});
