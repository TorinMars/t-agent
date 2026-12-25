import { useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { PageScope } from './page-scope.mjs';
import { PANEL_CONTENT_WIDTH, TopLayer } from './TopLayer.jsx';

// A page over the Settings home (an app's page, a plugin's page; "The panel" in docs/design/page-navigation.md). On a computer it is the panel every app
// has. Its title row has a back arrow at the left that goes back one page (to the Settings group the page was opened from) and the close button at the top
// right, which closes the whole panel, Settings included (unsaved edits are asked about first); Escape and the system's Back go back one page. On a phone
// a full-screen dialog with a back arrow.
// `open` false: the page is going back up (wide only; the owner keeps it drawn until `onExited`). It also goes up with Settings when Settings closes.
export function PanelPage({ wide, page, titleId, title, translate, onBack, open = true, onExited, bodyClass, children }) {
  const body = (
    <PageScope.Provider value="shared">
      <Box className={bodyClass} sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2, p: 2, ...(wide ? { '& > *': { width: '100%', maxWidth: PANEL_CONTENT_WIDTH, flexShrink: 0 } } : {}) }}>
        {children}
      </Box>
    </PageScope.Provider>
  );
  const className = `h5-plugin-page${page.startsWith('app:') ? ' h5-app-page' : ''}`;
  // Under Settings (the usual way here) the panel's row has its way back; a page opened alone has only the close button.
  const settingsOpen = Boolean(window.H5UI && window.H5UI.get().settingsOpen);
  const [inSettings] = useState(settingsOpen);
  const back = inSettings ? <IconButton className="h5-plugin-page-back" edge="start" onClick={onBack} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton> : null;
  const closeAll = inSettings ? () => { window.H5UI.actions.closeSettings(); } : null;
  if (wide) {
    return (
      <TopLayer
        id={`h5-page-${page.replace(/[^a-z0-9-]/g, '-')}`} surface="settings:page" open={open && (!inSettings || settingsOpen)} onExited={onExited} wide onClose={onBack} title={title} titleId={titleId} titleClass="h5-plugin-page-title" translate={translate}
        closeClass={inSettings ? 'h5-plugin-page-close' : 'h5-plugin-page-back'} start={back} onCloseButton={closeAll} zIndex={1} restoreFocus={!page.startsWith('app:') || settingsOpen} rootProps={{ className, 'data-page': page, 'data-name': page }} paperClassName="h5-sheet-panel"
      >
        {body}
      </TopLayer>
    );
  }
  return (
    <Dialog open transitionDuration={0} onClose={onBack} className={className} data-page={page} data-name={page} aria-labelledby={titleId} fullScreen fullWidth maxWidth="sm" slotProps={{ paper: { className: 'h5-sheet-panel', sx: { backgroundImage: 'none' } } }}>
      <AppBar position="static" color="default" enableColorOnDark elevation={0} className="h5-sheet-header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Toolbar disableGutters sx={{ minHeight: 56, gap: 0.5, px: 0.5 }}>
          <IconButton className="h5-plugin-page-back" onClick={onBack} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
          <Typography id={titleId} className="h5-plugin-page-title" variant="h6" component="h2" noWrap translate={translate} sx={{ flex: '1 1 auto', minWidth: 0 }}>{title}</Typography>
        </Toolbar>
      </AppBar>
      {body}
    </Dialog>
  );
}
