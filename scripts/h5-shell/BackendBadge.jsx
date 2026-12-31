import React from 'react';
import Box from '@mui/material/Box';
import { alpha } from '@mui/material/styles';
import { t } from './common.jsx';
import { badgeOf, tagOf } from './agent-backend.mjs';
import { PRESS } from './theme.mjs';

// The small blue tag of a Claude session that runs on another backend ("DS" for DeepSeek, "GLM"; "Tags" in docs/design/agent-backends.md). It is a tag of the
// terminal, not a state: it stays after a restart and a resume, and a session on Official has none. It sits after the engine tag in the session header, the
// column header, the session rows, the Recent rows and the Recent sessions sheet. `backend` is the `backend` of a terminal row or a Recent entry;
// the colour is the theme's info blue, so it follows the dark and the light theme.
// With `onClick` (the session header) it is a button named "Switch backend" that opens the Switch backend dialog (BackendSwitch.jsx). It sits inside the
// header's own button (the task name), so a press or a key on it stops there and never reaches that button: it is a span with role="button", not a second <button>.
export const BackendBadge = React.memo(function BackendBadge({ backend, onClick, sx }) {
  const label = badgeOf({ backend });
  if (!label) return null;
  const tag = tagOf({ backend });
  const press = onClick ? {
    role: 'button', tabIndex: 0, 'aria-label': t('Switch backend'), 'aria-haspopup': 'dialog',
    onClick: event => { event.stopPropagation(); onClick(event); },
    onKeyDown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); onClick(event); } },
  } : tag !== label ? { role: 'img', 'aria-label': label } : null; // a screen reader hears the full name, not the short tag
  return (
    <Box
      component="span" className="h5-backend-badge" data-backend={label.toLowerCase()} translate="no" title={onClick ? t('Switch backend') : label} {...press}
      sx={[theme => ({
        flex: '0 0 auto', display: 'inline-block', boxSizing: 'border-box', height: 20, px: 0.75, borderRadius: 10, border: 1,
        color: 'info.light', bgcolor: alpha(theme.palette.info.main, 0.16), borderColor: alpha(theme.palette.info.main, 0.4),
        fontSize: 11, fontWeight: 600, lineHeight: '18px', letterSpacing: 0, textTransform: 'none', whiteSpace: 'nowrap',
        ...(onClick ? {
          cursor: 'pointer', position: 'relative', pointerEvents: 'auto', // the header's task button is inert while the sidebar is docked: the tag is not
          // 44px touch target around the 20px tag (MD2), without making the tag taller.
          '&::before': { content: '""', position: 'absolute', top: '50%', left: '50%', width: 'max(100%, 44px)', height: 44, transform: 'translate(-50%, -50%)' },
          '@media (hover: hover)': { '&:hover': { bgcolor: alpha(theme.palette.info.main, 0.28) } },
          '&:focus-visible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: 1 },
          ...PRESS,
        } : null),
      }), ...(Array.isArray(sx) ? sx : sx ? [sx] : [])]}
    >
      {tag}
    </Box>
  );
});
