import { useEffect } from 'react';
import Box from '@mui/material/Box';
import GlobalStyles from '@mui/material/GlobalStyles';
import { Downloads } from './Downloads.jsx';
import { History } from './History.jsx';
import { Bookmarks } from './Bookmarks.jsx';
import { ImportChrome } from './ImportChrome.jsx';
import { Settings } from './Settings.jsx';
import { Extensions } from './Extensions.jsx';
import { SiteSettings } from './SiteSettings.jsx';
import { NewTab } from './NewTab.jsx';

const TITLES = { downloads: 'Downloads', history: 'History', bookmarks: 'Bookmarks', import: 'Import from Chrome', settings: 'Settings', extensions: 'Extensions', 'site-settings': 'Site settings', newtab: 'New Tab' };

// The page of one internal address: the tab's title follows the page, and the page fills the tab.
export function InternalApp({ api, page, search }) {
  useEffect(() => { document.title = TITLES[page] || 'T-Agent Browser'; }, [page]);
  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default', color: 'text.primary', typography: 'body2' }}>
      <GlobalStyles styles={{ 'html, body': { margin: 0, background: '#121212' }, a: { color: 'inherit', textDecoration: 'none' } }} />
      {page === 'history' && <History api={api} />}
      {page === 'bookmarks' && <Bookmarks api={api} search={search} />}
      {page === 'downloads' && <Downloads api={api} />}
      {page === 'import' && <ImportChrome api={api} />}
      {page === 'settings' && <Settings api={api} />}
      {page === 'extensions' && <Extensions api={api} />}
      {page === 'site-settings' && <SiteSettings api={api} search={search} />}
      {page === 'newtab' && <NewTab api={api} />}
    </Box>
  );
}
