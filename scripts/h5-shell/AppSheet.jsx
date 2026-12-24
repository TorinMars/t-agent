import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { PageScope } from './page-scope.mjs';
import { NavMenuButton } from './NavMenuButton.jsx';
import { openAppSettings } from './app-open.mjs';
import { appById } from './apps-registry.mjs';
import { settingsIdOf } from './command-index.mjs';
import { PANEL_CONTENT_WIDTH, TopLayer } from './TopLayer.jsx';

// The frame of an app that is a view of existing parts: Usage time (the Time view, UsageTimeApp.jsx), Memories (the Memories view with its digest, MemoriesApp.jsx), Engine proxy,
// Private network and Shared clipboard, opened over the page by `state.app` ("Built in step 9" in docs/design/apps-built-steps-6-11.md). A computer: the panel every app has
// (TopLayer.jsx, "The panel" in docs/design/page-navigation.md). A phone: a full-screen MUI Dialog (the menu button at the left, the close button at the right; Escape and the
// phone's back button close it through back.mjs like any dialog). Its header has the name and one action, App settings, which opens the app's page of the Settings home (`app:<id>`).
// The settings of an app are not drawn here: the page holds the On switch, the pin, the use and a way back to this view; the recording switches are in Advanced › Usage recording.
export function AppSheet({ id, open, wide, ui, onClose, width = PANEL_CONTENT_WIDTH, children }) {
  const entry = appById(id);
  const titleId = `h5-${id}-title`;
  const settings = <IconButton id={`h5-${id}-settings`} className="h5-app-sheet-settings" onClick={() => openAppSettings(ui, { settingsId: settingsIdOf(entry) })} {...named(t('App settings'))}><Icon name="setting" size={22} /></IconButton>;
  const body = (
    <PageScope.Provider value="shared">
      <Box className="h5-app-sheet-body" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2, p: 2, ...(wide ? { '& > *': { width: '100%', maxWidth: width, flexShrink: 0 } } : {}) }}>
        {children}
      </Box>
    </PageScope.Provider>
  );
  if (wide) {
    return (
      <TopLayer
        id={`h5-${id}-page`} surface={id} open={open} wide onClose={onClose} title={t(entry.title)} titleId={titleId} titleClass="h5-app-sheet-title" closeClass="h5-app-sheet-close" extra={settings}
        rootProps={{ className: 'h5-app-sheet', 'data-app': id }} paperClassName="h5-sheet-panel"
      >
        {body}
      </TopLayer>
    );
  }
  return (
    <Dialog
      open={open} onClose={onClose} id={`h5-${id}-page`} className="h5-app-sheet" data-app={id} aria-labelledby={titleId} transitionDuration={0}
      fullScreen fullWidth maxWidth={false}
      slotProps={{ paper: { className: 'h5-sheet-panel', sx: { backgroundImage: 'none' } } }} data-nav-page=""
    >
      <AppBar position="static" color="default" enableColorOnDark elevation={0} className="h5-sheet-header" sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Toolbar disableGutters sx={{ minHeight: 56, gap: 0.5, px: 0.5 }}>
          <NavMenuButton id={`h5-${id}-menu`} />
          <Typography id={titleId} className="h5-app-sheet-title" variant="h6" component="h2" noWrap sx={{ flex: '1 1 auto', minWidth: 0 }}>{t(entry.title)}</Typography>
          {settings}
          <IconButton className="h5-app-sheet-close" onClick={onClose} {...named(t('Close'))}><Icon name="close" size={22} /></IconButton>
        </Toolbar>
      </AppBar>
      {body}
    </Dialog>
  );
}
