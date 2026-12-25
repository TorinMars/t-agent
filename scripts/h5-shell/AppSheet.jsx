import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import { named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { PageScope } from './page-scope.mjs';
import { openAppSettings } from './app-open.mjs';
import { appById } from './apps-registry.mjs';
import { settingsIdOf } from './command-index.mjs';
import { PANEL_CONTENT_WIDTH, TopLayer } from './TopLayer.jsx';

// The frame of an app that is a view of existing parts: Usage time (the Time view, UsageTimeApp.jsx), Memories (the Memories view with its digest, MemoriesApp.jsx), Engine proxy,
// Private network and Shared clipboard, opened over the page by `state.app` ("Built in step 9" in docs/design/apps-built-steps-6-11.md). A computer: the panel every app has
// (TopLayer.jsx, "The panel" in docs/design/page-navigation.md). A phone: a top layer of the same frame ("The layers" there; the menu button at the left, the close button at the
// right; Escape and the phone's back button close it through back.mjs). Its header has the name and one action, App settings, which opens the app's page of the Settings home (`app:<id>`).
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
  return (
    <TopLayer
      id={`h5-${id}-page`} surface={id} open={open} wide={wide} onClose={onClose} title={t(entry.title)} titleId={titleId} titleClass="h5-app-sheet-title" closeClass="h5-app-sheet-close" extra={settings}
      menuId={`h5-${id}-menu`} rootProps={{ className: 'h5-app-sheet', 'data-app': id }} paperClassName="h5-sheet-panel"
    >
      {body}
    </TopLayer>
  );
}
