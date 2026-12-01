import React from 'react';
import Box from '@mui/material/Box';
import { alpha } from '@mui/material/styles';
import { badgeOf } from './claude-backend.mjs';

// The small blue tag of a Claude session that runs on another backend ("DeepSeek"; "Claude backends" in docs/design/claude-backends.md). It is a tag of the
// terminal, not a state: it stays after a restart and a resume, and a session on Anthropic has none. It sits after the engine tag in the session header, the
// column header, the session rows, the Recent rows and the Recent sessions sheet. `backend` is the `backend` of a terminal row or a Recent entry;
// the colour is the theme's info blue, so it follows the dark and the light theme.
export const BackendBadge = React.memo(function BackendBadge({ backend, sx }) {
  const label = badgeOf({ backend });
  if (!label) return null;
  return (
    <Box
      component="span" className="h5-backend-badge" data-backend={label.toLowerCase()} translate="no" title={label}
      sx={[theme => ({
        flex: '0 0 auto', display: 'inline-block', boxSizing: 'border-box', height: 20, px: 0.75, borderRadius: 10, border: 1,
        color: 'info.light', bgcolor: alpha(theme.palette.info.main, 0.16), borderColor: alpha(theme.palette.info.main, 0.4),
        fontSize: 11, fontWeight: 600, lineHeight: '18px', letterSpacing: 0, textTransform: 'none', whiteSpace: 'nowrap',
      }), ...(Array.isArray(sx) ? sx : sx ? [sx] : [])]}
    >
      {label}
    </Box>
  );
});
